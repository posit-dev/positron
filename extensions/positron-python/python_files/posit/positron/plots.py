#
# Copyright (C) 2023-2024 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

from __future__ import annotations

import base64
import logging
import sys
import uuid
from typing import TYPE_CHECKING, Any, Protocol, cast

from .execute_request import PositronExecuteRequest
from .plot_comm import (
    GetIntrinsicSizeRequest,
    GetMetadataRequest,
    IntrinsicSize,
    PlotBackendMessageContent,
    PlotFrontendEvent,
    PlotMetadata,
    PlotOrigin,
    PlotRange,
    PlotRenderFormat,
    PlotRenderSettings,
    PlotResult,
    PlotSize,
    PlotUnit,
    RenderRequest,
    RenderSize,
)
from .positron_comm import CommMessage, JsonRpcErrorCode, PositronComm

if TYPE_CHECKING:
    from collections.abc import Callable

    from matplotlib.figure import Figure

    from .session_mode import SessionMode
    from .utils import JsonRecord

logger = logging.getLogger(__name__)


# The kind of the plots that `patch/holoviews.py` opens.
HOLOVIEWS_KIND = "HoloViews"

# Formats for which a size in inches is exact.
VECTOR_FORMATS = ("pdf", "svg")

MIME_TYPE = {
    "png": "image/png",
    "svg": "image/svg+xml",
    "pdf": "application/pdf",
    "jpeg": "image/jpeg",
    "tiff": "image/tiff",
}


def _render_to_plot_result(
    render: Callable[[RenderSize | None, float, str], bytes],
    settings: PlotRenderSettings,
    pixels_per_inch: Callable[[], float | None] | None = None,
) -> PlotResult:
    """
    Render a plot and return a PlotResult with base64-encoded data.

    `pixels_per_inch`, if given, reports the pixels per inch the render was drawn at.
    """
    # Render settings always hold a pixel size; the renderer takes a unit-tagged size.
    size = (
        RenderSize(width=settings.size.width, height=settings.size.height, unit=PlotUnit.Pixels)
        if settings.size is not None
        else None
    )
    rendered = render(size, settings.pixel_ratio, settings.format.value)
    return PlotResult(
        data=base64.b64encode(rendered).decode(),
        mime_type=MIME_TYPE[settings.format.value],
        settings=settings,
        pixels_per_inch=pixels_per_inch() if pixels_per_inch is not None else None,
    )


def _current_execution() -> tuple[str, str, PlotOrigin | None]:
    """Get the ID, code, and source origin of the execute_request currently being handled."""
    # Imported lazily to avoid a circular import.
    from .positron_ipkernel import PositronIPyKernel

    kernel = cast("PositronIPyKernel", PositronIPyKernel.instance())
    parent = kernel.get_parent("shell")
    header: dict[str, Any] = cast("dict[str, Any]", parent.get("header", {}))
    content: dict[str, Any] = cast("dict[str, Any]", parent.get("content", {}))

    code_location = PositronExecuteRequest.from_message(parent).code_location
    origin = None
    if code_location is not None:
        origin = PlotOrigin(
            uri=code_location.uri,
            range=PlotRange(
                start_line=code_location.range.start.line,
                start_character=code_location.range.start.character,
                end_line=code_location.range.end.line,
                end_character=code_location.range.end.character,
            ),
        )

    return header.get("msg_id", ""), content.get("code", ""), origin


class Plot:
    """
    The backend representation of a frontend plot instance.

    Parameters
    ----------
    comm
        The communication channel to the frontend plot instance.
    render
        A callable that renders the plot. See `plot_comm.RenderRequest` for parameter details.
    intrinsic_size
        The intrinsic size of the plot in inches.
    kind
        The kind of plot, e.g., 'Matplotlib', 'Seaborn', 'plotnine'.
    execution_id
        The ID of the execute_request that produced the plot.
    code
        The code fragment that produced the plot.
    figure_num
        The matplotlib figure number, used for generating plot names.
    plots_service
        Reference to the plots service for accessing render settings.
    on_close
        An optional callback to invoke when the plot is closed. Used to clean up
        external resources (e.g., closing the matplotlib figure).
    origin
        The source location of the code that produced the plot, if known.
    pixels_per_inch
        An optional callable that returns the pixels per inch, at a pixel ratio of 1, of the
        plot's last render. Sent with every render so the frontend can convert pixels to inches.
    figure
        The matplotlib figure that `render` draws, to save when the session is suspended.
    """

    def __init__(
        self,
        comm: PositronComm,
        render: Renderer,
        intrinsic_size: tuple[int, int],
        kind: str,
        execution_id: str,
        code: str,
        figure_num: int | str,
        plots_service: PlotsService,
        on_close: Callable[[], None] | None = None,
        origin: PlotOrigin | None = None,
        pixels_per_inch: Callable[[], float | None] | None = None,
        figure: Figure | None = None,
    ) -> None:
        self._comm = comm
        self._render = render
        self._intrinsic_size = intrinsic_size
        self._kind = kind
        self._execution_id = execution_id
        self._code = code
        self._figure_num = figure_num
        self._plots_service = plots_service
        self._on_close = on_close
        self._origin = origin
        self._pixels_per_inch = pixels_per_inch
        self.figure = figure

        self._closed = False

        # The settings of this plot's last render, which reflect its own sizing policy in
        # the frontend (e.g. Square). Pre-renders for show and update events use these.
        self._last_render_settings: PlotRenderSettings | None = None

        self._comm.on_msg(self._handle_msg, PlotBackendMessageContent)
        self._comm.on_close(self._handle_close)

    @property
    def closed(self) -> bool:
        """Whether the plot is closed."""
        return self._closed

    def _open(self) -> None:
        """Re-open the plot after it's been closed."""
        if not self._closed:
            return

        self._comm.open()
        self._closed = False
        self._plots_service.register_plot(self)

    def close(self) -> None:
        """Close the plot."""
        if self._closed:
            return
        self._closed = True

        # Invoke the on_close callback to clean up external resources.
        if self._on_close is not None:
            self._on_close()

        self._comm.close()

        # Drop the service's reference so the figure can be garbage collected.
        self._plots_service.unregister_plot(self)

    def show(self) -> None:
        """Show the plot."""
        if self._closed:
            # No need to send a show event since opening the comm will trigger a render from the frontend.
            self._open()
        else:
            pre_render = self._generate_pre_render()
            params: JsonRecord = (
                cast("JsonRecord", {"pre_render": pre_render.dict()}) if pre_render else {}
            )
            self._comm.send_event(PlotFrontendEvent.Show, params)

    def update(self) -> None:
        """Notify the frontend that the plot needs to be rerendered."""
        if self._closed:
            # No need to send an update event since opening the comm will trigger a render from the frontend.
            self._open()
        else:
            pre_render = self._generate_pre_render()
            params: JsonRecord = (
                cast("JsonRecord", {"pre_render": pre_render.dict()}) if pre_render else {}
            )
            self._comm.send_event(PlotFrontendEvent.Update, params)

    def _generate_pre_render(self) -> PlotResult | None:
        """Generate a pre-render at the plot's last render settings, else the service's."""
        settings = self._last_render_settings or self._plots_service.get_render_settings()
        if settings is None:
            return None
        try:
            return _render_to_plot_result(self._render, settings, self._pixels_per_inch)
        except Exception:
            logger.warning("Failed to generate pre-render", exc_info=True)
            return None

    def _handle_msg(
        self, msg: CommMessage[PlotBackendMessageContent], _raw_msg: JsonRecord
    ) -> None:
        request = msg.content.data
        if isinstance(request, RenderRequest):
            self._handle_render(
                request.params.size,
                request.params.pixel_ratio,
                request.params.format,
                preview=request.params.preview is True,
            )
        elif isinstance(request, GetIntrinsicSizeRequest):
            self._handle_get_intrinsic_size()
        elif isinstance(request, GetMetadataRequest):
            self._handle_get_metadata()
        else:
            logger.warning(f"Unhandled request: {request}")

    def _handle_render(
        self,
        size: RenderSize | None,
        pixel_ratio: float,
        format_: str,
        *,
        preview: bool,
    ) -> None:
        # Inch sizes are only meaningful for vector formats, where the page size is exact.
        if size is not None and size.unit == PlotUnit.Inches and format_ not in VECTOR_FORMATS:
            self._comm.send_error(
                JsonRpcErrorCode.INVALID_PARAMS,
                f"A size in inches is only supported for vector formats, not '{PlotRenderFormat(format_).value}'.",
            )
            return

        try:
            rendered = self._render(size, pixel_ratio, format_)
        except Exception:
            # Render may fail if the underlying figure has been destroyed (e.g., after plt.close()).
            # The figure can still be rendered in many cases since matplotlib keeps the figure
            # object alive, but edge cases may fail. Log and return an error to the frontend.
            logger.warning("Failed to render plot (figure may have been destroyed)", exc_info=True)
            self._comm.send_error(
                JsonRpcErrorCode.INTERNAL_ERROR,
                "Failed to render plot. The figure may have been closed.",
            )
            return

        data = base64.b64encode(rendered).decode()
        # An inch render is a one-off export with no pixel settings to report or pre-render at.
        settings = None
        if size is None or size.unit == PlotUnit.Pixels:
            settings = PlotRenderSettings(
                size=None
                if size is None
                else PlotSize(width=int(size.width), height=int(size.height)),
                pixel_ratio=pixel_ratio,
                format=PlotRenderFormat(format_),
            )
        # Pre-render at the settings a plot view last asked for, not a Save or Copy Plot render's.
        if settings is not None and not preview:
            self._last_render_settings = settings
        result = PlotResult(
            data=data,
            mime_type=MIME_TYPE[format_],
            settings=settings,
            pixels_per_inch=self._pixels_per_inch() if self._pixels_per_inch is not None else None,
        ).dict()
        self._comm.send_result(data=result)

    def _handle_get_intrinsic_size(self) -> None:
        if self._intrinsic_size is None:
            result = None
        else:
            result = IntrinsicSize(
                width=self._intrinsic_size[0],
                height=self._intrinsic_size[1],
                unit=PlotUnit.Inches,
                source=self._kind,
            ).dict()
        self._comm.send_result(data=result)

    def _metadata(self) -> PlotMetadata:
        return PlotMetadata(
            name=_plot_name(self._kind, self._figure_num),
            kind=self._kind,
            execution_id=self._execution_id,
            code=self._code,
            origin=self._origin,
        )

    def _handle_get_metadata(self) -> None:
        self._comm.send_result(data=self._metadata().dict())

    def suspend_record(self) -> dict[str, Any]:
        """What a suspend saves with the figure, as JSON data."""
        return {
            "metadata": self._metadata().dict(),
            "figure_num": self._figure_num,
            "intrinsic_size": [float(x) for x in self._intrinsic_size],
        }

    def _handle_close(self, _msg: JsonRecord) -> None:
        self.close()


def _load_matplotlib_backend() -> None:
    """
    Load the session's matplotlib backend, as creating a first figure does.

    Otherwise pyplot loads it when the user next plots, which closes open figures in some
    versions of matplotlib.
    """
    if "positron.matplotlib_backend.console" not in sys.modules:
        import matplotlib
        import matplotlib.pyplot as plt

        plt.switch_backend(matplotlib.get_backend())


def _plot_name(kind: str, figure_num: int | str) -> str:
    """A short but meaningful name for the plot."""
    return f"{kind} {figure_num}"


class Renderer(Protocol):
    """A callable that renders a plot. See `plot_comm.RenderRequest` for parameter details."""

    def __call__(self, size: RenderSize | None, pixel_ratio: float, format_: str) -> bytes: ...


class PlotsService:
    """
    The plots service is responsible for managing `Plot` instances.

    Paramaters
    ----------
    target_name
        The name of the target for plot comms, as defined in the frontend.
    session_mode
        The session mode that the kernel was started in.
    """

    def __init__(self, target_name: str, session_mode: SessionMode):
        self._target_name = target_name
        self._session_mode = session_mode

        self._plots: list[Plot] = []

        # The settings to pre-render new and changed plots at, sent by the frontend's
        # `did_change_plots_render_settings` notification. None until the first one
        # arrives, and plots aren't pre-rendered until then.
        self._current_render_settings: PlotRenderSettings | None = None

    def update_render_settings(self, settings: PlotRenderSettings) -> None:
        """Update the current render settings used for pre-rendering."""
        self._current_render_settings = settings

    def get_render_settings(self) -> PlotRenderSettings | None:
        """Get the current render settings used for pre-rendering."""
        return self._current_render_settings

    def create_plot(
        self,
        render: Renderer,
        intrinsic_size: tuple[int, int],
        kind: str,
        figure_num: int | str,
        on_close: Callable[[], None] | None = None,
        *,
        pre_render: bool = True,
        pixels_per_inch: Callable[[], float | None] | None = None,
        figure: Figure | None = None,
        metadata: PlotMetadata | None = None,
    ) -> Plot:
        """
        Create a plot for the execute_request currently being handled.

        Parameters
        ----------
        render
            A callable that renders the plot. See `plot_comm.RenderRequest` for parameter details.
        intrinsic_size
            The intrinsic size of the plot in inches.
        kind
            The kind of plot, e.g., 'Matplotlib', 'Seaborn', 'plotnine'.
        figure_num
            The figure number, used for generating plot names.
        on_close
            An optional callback to invoke when the plot is closed.
        pre_render
            Whether to send a pre-render with comm_open. Pass False when the plot has nothing
            drawn yet, so the frontend doesn't show an empty image that a later show replaces.
        pixels_per_inch
            An optional callable that returns the pixels per inch of the plot's last render.
        figure
            The matplotlib figure that `render` draws, to save when the session is suspended.
        metadata
            The metadata of a plot restored from a suspend, instead of the current execution's.

        See Also
        --------
        Plot
        """
        comm_id = str(uuid.uuid4())
        logger.info(f"Creating plot with comm {comm_id}")

        # Send the name with comm_open so the frontend has it before the metadata reply,
        # which waits until the kernel is idle.
        open_data: dict = {"name": _plot_name(kind, figure_num), "kind": kind}

        # Pre-render so the frontend can show the plot without asking for a render, which
        # waits until the kernel is idle. Skip it until the frontend has sent render
        # settings: an image at a guessed size would be shown and then replaced.
        render_settings = self._current_render_settings
        if pre_render and render_settings is not None:
            try:
                rendered = _render_to_plot_result(render, render_settings, pixels_per_inch)
                open_data["pre_render"] = rendered.dict()
            except Exception:
                logger.warning("Failed to generate pre-render for comm_open", exc_info=True)

        if metadata is None:
            execution_id, code, origin = _current_execution()
        else:
            execution_id, code, origin = metadata.execution_id, metadata.code, metadata.origin

        plot_comm = PositronComm.create(self._target_name, comm_id, data=open_data)
        plot = Plot(
            plot_comm,
            render,
            intrinsic_size,
            kind,
            execution_id,
            code,
            figure_num,
            self,
            on_close,
            origin,
            pixels_per_inch,
            figure,
        )
        self.register_plot(plot)
        return plot

    def register_plot(self, plot: Plot) -> None:
        """Track an open plot so that it's closed on shutdown."""
        if plot not in self._plots:
            self._plots.append(plot)

    def unregister_plot(self, plot: Plot) -> None:
        """Stop tracking a closed plot."""
        if plot in self._plots:
            self._plots.remove(plot)

    def suspended_plots(self) -> list[tuple[Figure, dict[str, Any]]]:
        """The figure and record of each open plot, oldest first, for a suspend to save."""
        result = []
        for plot in self._plots:
            if plot.figure is None:
                continue
            record = plot.suspend_record()
            if record["metadata"]["kind"] != HOLOVIEWS_KIND:
                from .matplotlib_backend import console

                record["pyplot"] = console.pyplot_record(plot.figure)
            result.append((plot.figure, record))
        return result

    def restore_plots(self, plots: list[tuple[Figure, dict[str, Any]]]) -> None:
        """Reopen the plots of a suspended session."""
        for figure, record in plots:
            try:
                if record["metadata"]["kind"] == HOLOVIEWS_KIND:
                    from .patch.holoviews import restore_plot
                else:
                    _load_matplotlib_backend()
                    from .matplotlib_backend.console import restore_plot
                restore_plot(figure, record)
            except Exception:  # noqa: PERF203
                logger.warning("Could not restore a plot", exc_info=True)

    def shutdown(self) -> None:
        """Shutdown the plots service."""
        for plot in list(self._plots):
            # Closing a plot unregisters it.
            plot.close()

#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""
Patches for Altair to improve the experience in Positron.

In a console, Altair's default renderer sends the chart as an HTML snippet, which
the Plots pane shows in a webview with no URL. Such plots can't be opened in a
browser.

We register a renderer that writes the chart to a standalone HTML file and opens
it, which sends it to the Plots pane as an HTML plot, the same as Plotly plots.
"""

import logging
import tempfile
import webbrowser
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ..session_mode import SessionMode

logger = logging.getLogger(__name__)

RENDERER_NAME = "positron"

# Added to the page's <head> so charts with `height="container"` fill the Plots pane (#4892).
# Vega marks these charts `fit-y`, on `.vega-embed` or, when the actions menu shows, on
# `.chart-wrapper`. Vega also marks fixed-size charts with `autosize="fit"` the same way, so
# the renderer adds this only to charts with `height="container"`.
#
# - Height: only the elements above the chart get a height, and the body loses its margin,
#   which would otherwise add a scrollbar.
# - Stacked controls: Altair's page makes `.vega-embed` a flex row, keyed on the chart id, so
#   overriding it needs !important. Without the actions menu the controls are its direct child
#   and would sit beside the chart at its full height.
# - Block marks: an inline chart sits on the text baseline and overflows by a few pixels; the
#   scrollbar that adds takes width from the chart.
# - Actions button: Altair keeps it in the layout, but it is added after Vega first measures,
#   so the chart width changed between draws. Taking it out of the layout puts it in the
#   padding Vega reserves for it. Altair's rule is keyed on the chart id, so overriding it
#   needs !important.
# - Clip: after the pane shrinks, the old chart overflows until Vega redraws, and Vega
#   measures the scrollbars that adds. Only charts sized to the pane both ways, and without
#   input controls, which sit below the chart in the same box.
# - Input controls: Vega sizes the chart to its container's clientHeight and puts the controls
#   (`.vega-bindings`, empty when there are none) inside that same container, so the controls
#   would be pushed out of view (#17458). The script shrinks the container by the controls'
#   height and fires a window resize, the only event on which Vega measures the container
#   again. A no-op animation on the controls signals when they appear. The chart keeps a
#   minimum height, so a short pane scrolls instead of hiding the chart.
FILL_PANE_HEAD = """
  <style>
    :has(.vega-embed.fit-y, .chart-wrapper.fit-y),
    .vega-embed.fit-y {
      height: 100%;
    }
    body:has(.vega-embed.fit-y, .chart-wrapper.fit-y) {
      margin: 0;
    }
    .fit-y > .marks {
      display: block;
    }
    .vega-embed.fit-y {
      display: block !important;
    }
    .fit-x.fit-y:has(> .marks):not(:has(> .vega-bindings:not(:empty))) {
      overflow: hidden;
    }
    .vega-embed:has(> .chart-wrapper.fit-x) > details {
      position: absolute !important;
      top: 0;
      right: 0;
    }
    .fit-y > .vega-bindings:not(:empty) {
      animation: positron-vega-bindings 1ms;
    }
    @keyframes positron-vega-bindings {
      from { opacity: 0.99; }
      to { opacity: 1; }
    }
  </style>
  <script>
    document.addEventListener('animationstart', event => {
      if (event.animationName !== 'positron-vega-bindings') {
        return;
      }
      const bindings = event.target;
      const chart = bindings.parentElement;
      new ResizeObserver(() => {
        const style = getComputedStyle(bindings);
        const height = bindings.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
        chart.style.height = 'max(150px, 100% - ' + height + 'px)';
        window.dispatchEvent(new Event('resize'));
      }).observe(bindings);
    });
  </script>
"""


def positron_altair_renderer(spec: dict[str, Any], **metadata: Any) -> dict[str, Any]:
    """
    Altair renderer that writes the chart to an HTML file and opens it.

    Positron sends the file to the Plots pane. The page loads Vega from a CDN.

    Args:
        spec: The Vega-Lite spec of the chart.
        metadata: Renderer options, such as `embed_options`.

    Returns:
        An empty MIME bundle, since the chart is shown in the Plots pane.
    """
    import altair as alt
    from altair.utils.html import spec_to_html

    html = spec_to_html(
        spec,
        mode="vega-lite",
        vega_version=alt.VEGA_VERSION,
        vegaembed_version=alt.VEGAEMBED_VERSION,
        vegalite_version=alt.VEGALITE_VERSION,
        embed_options=metadata.get("embed_options"),
    )
    if spec.get("height") == "container":
        html = html.replace("</head>", f"{FILL_PANE_HEAD}</head>", 1)
    with tempfile.NamedTemporaryFile(
        mode="w",
        suffix=".html",
        prefix="positron_altair_",
        delete=False,
        encoding="utf-8",
    ) as f:
        f.write(html)

    # Positron's browser sends HTML files opened from this function to the Plots pane.
    webbrowser.open(f"file://{f.name}")
    return {}


def patch_altair_renderer(session_mode: "SessionMode") -> None:
    """
    Make Altair show charts in the Plots pane as HTML plots.

    The renderer is enabled only while Altair's default renderer is active, so a
    renderer that the user chooses still applies.

    Args:
        session_mode: The mode that the kernel application was started in.
    """
    from ..session_mode import SessionMode

    if session_mode == SessionMode.NOTEBOOK:
        # Notebooks render Altair charts inline.
        return

    try:
        import altair as alt
    except (ImportError, TypeError):
        # On Python 3.10, Altair fails to import with a TypeError after the
        # vendored typing_extensions (pinned below 4.11) is loaded. See #17381.
        return

    alt.renderers.register(RENDERER_NAME, positron_altair_renderer)
    if alt.renderers.active == "default":
        alt.renderers.enable(RENDERER_NAME)
    logger.debug("Registered the Positron Altair renderer")

/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './runtimeStatus.css';

// Other dependencies.
import { POSITRON_RUNTIME_STATE_ICON_ACTIVE, POSITRON_RUNTIME_STATE_ICON_DISCONNECTED, POSITRON_RUNTIME_STATE_ICON_IDLE, POSITRON_RUNTIME_STATE_ICON_NOT_STARTED, POSITRON_RUNTIME_STATE_ICON_SUSPENDED } from '../../../../common/theme.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { localize } from '../../../../../nls.js';
import { asCssVariable, ColorIdentifier } from '../../../../../platform/theme/common/colorUtils.js';
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { Icon } from '../../../../../platform/positronActionBar/browser/components/icon.js';
import { RuntimeStatus } from '../../common/sessionDisplayUtils.js';

const positronRuntimeStatusActiveIcon = registerIcon(
	'positron-runtime-status-active',
	Codicon.positronStatusActive,
	localize('positronRuntimeStatusActiveIcon', 'Icon to indicate the \'active\' status of an interpreter session.')
);

const positronRuntimeStatusDisconnectedIcon = registerIcon(
	'positron-runtime-status-disconnected',
	Codicon.positronStatusDisconnected,
	localize('positronRuntimeStatusDisconnectedIcon', 'Icon to indicate the \'disconnected\' status of an interpreter session.')
);

const positronRuntimeStatusIdleIcon = registerIcon(
	'positron-runtime-status-idle',
	Codicon.positronStatusIdle,
	localize('positronRuntimeStatusIdleIcon', 'Icon to indicate the \'idle\' status of an interpreter session.')
);

const positronRuntimeStatusNotStartedIcon = registerIcon(
	'positron-runtime-status-not-started',
	Codicon.positronStatusIdle,
	localize('positronRuntimeStatusNotStartedIcon', 'Icon to indicate that no interpreter session has started yet.')
);

const positronRuntimeStatusSuspendedIcon = registerIcon(
	'positron-runtime-status-suspended',
	Codicon.debugPause,
	localize('positronRuntimeStatusSuspendedIcon', 'Icon to indicate that an interpreter session is suspended.')
);

const statusToIcon: Record<RuntimeStatus, ThemeIcon> = {
	[RuntimeStatus.Active]: positronRuntimeStatusActiveIcon,
	[RuntimeStatus.Disconnected]: positronRuntimeStatusDisconnectedIcon,
	[RuntimeStatus.Idle]: positronRuntimeStatusIdleIcon,
	[RuntimeStatus.NotStarted]: positronRuntimeStatusNotStartedIcon,
	[RuntimeStatus.Suspended]: positronRuntimeStatusSuspendedIcon,
};

const statusToIconColor: Record<RuntimeStatus, ColorIdentifier> = {
	[RuntimeStatus.Active]: POSITRON_RUNTIME_STATE_ICON_ACTIVE,
	[RuntimeStatus.Disconnected]: POSITRON_RUNTIME_STATE_ICON_DISCONNECTED,
	[RuntimeStatus.Idle]: POSITRON_RUNTIME_STATE_ICON_IDLE,
	[RuntimeStatus.NotStarted]: POSITRON_RUNTIME_STATE_ICON_NOT_STARTED,
	[RuntimeStatus.Suspended]: POSITRON_RUNTIME_STATE_ICON_SUSPENDED,
};

export interface RuntimeStatusIconProps {
	status: RuntimeStatus;
}

export const RuntimeStatusIcon = ({ status }: RuntimeStatusIconProps) => {
	const icon = statusToIcon[status];
	const colorId = statusToIconColor[status];
	const color = asCssVariable(colorId);
	return <Icon
		className={positronClassNames({
			'animate-spin': status === RuntimeStatus.Active,
			'runtime-status-suspended': status === RuntimeStatus.Suspended,
		})}
		data-testid={`runtime-status-${status.toLowerCase()}`}
		icon={icon}
		style={{ color }}
	/>;
};

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import { createConnection, ProposedFeatures } from 'vscode-languageserver/node';
import { startHost } from '../core/lspHost';

const connection = createConnection(ProposedFeatures.all);
startHost(connection, { configSection: 'vfp', requestPrefix: 'asistenteVfp', diagnosticSource: 'Asistente VFP' });

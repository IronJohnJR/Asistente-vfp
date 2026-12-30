/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/**
 * API para las extensiones que especializan Asistente VFP: el núcleo (`asistente-core`) y el servidor de
 * lenguaje (`src/lsp`) en un solo import. Quien no necesita editor importa `asistente-core` directamente.
 */
export * from 'asistente-core';
export * from '../lsp';

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

/** API pública del núcleo. La importan las extensiones que lo especializan para un framework. */
export * from './model';
export * from './uri';
export * from './plugin';
export * from './text/encoding';
export * from './text/scanner';
export * from './text/logicalLines';
export * from './parser/prgParser';
export * from './parser/noteParser';
export * from './parser/noteMarkdown';
export * from './index/symbolIndex';
export * from './index/workspaceScanner';
export * from './features/resolve';
export * from './features/assignments';
export * from './features/context';
export * from './features/references';
export * from './features/documentHighlight';
export * from './features/callHierarchy';
export * from './features/inlayHints';
export * from './features/codeLens';
export * from './features/completion';
export * from './data/nativeFunctions';
export * from './features/hover';
export * from './features/signatureHelp';
export * from './features/navigation';
export * from './features/documentLinks';
export * from './features/rules';
export * from './features/suppressions';
export * from './features/deprecatedUses';
export * from './features/unusedLocals';
export * from './features/methodLength';
export * from './features/nesting';
export * from './text/blocks';
export * from './features/diagnostics';
export * from './features/noteDiagnostics';
export * from './features/noteEditor';
export * from './features/argumentTypes';
export * from './features/undeclaredVariables';
export * from './features/semanticTokens';
export * from './features/folding';
export * from './features/selectionRange';
export * from './features/rename';
export * from './trace';
export * from './lspHost';

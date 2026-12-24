/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright (c) 2026 Juan Rossano. */

import * as path from 'path';
import * as vscode from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';

let client: LanguageClient | undefined;

/**
 * Avisa si hay otra extensión instalada que compita con esta (que registre el lenguaje `foxpro`,
 * tome F12 o duplique el Outline). Los ids los declara el usuario en `vfp.conflictingExtensions`:
 * el núcleo no conoce ninguna de antemano.
 */
function warnConflictingExtensions(): void {
  const ids = vscode.workspace.getConfiguration('vfp').get<string[]>('conflictingExtensions') ?? [];
  for (const id of ids) {
    const ext = vscode.extensions.getExtension(id);
    if (!ext) continue;
    const nombre = (ext.packageJSON?.displayName as string) || id;
    void vscode.window.showWarningMessage(
      `Asistente VFP: también está instalada "${nombre}", que puede duplicar resultados o tomar F12. Conviene desactivar una de las dos.`,
    );
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const serverModule = context.asAbsolutePath(path.join('dist', 'server.js'));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: { module: serverModule, transport: TransportKind.ipc, options: { execArgv: ['--nolazy', '--inspect=6009'] } },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: 'file', language: 'foxpro' }],
    synchronize: {
      fileEvents: vscode.workspace.createFileSystemWatcher('**/*.{prg,PRG,Prg}'),
    },
    initializationOptions: {
      storagePath: context.storageUri?.fsPath ?? context.globalStorageUri.fsPath,
      // Define el proyecto activo: la carpeta del .code-workspace ("path": ".").
      workspaceFile: vscode.workspace.workspaceFile?.scheme === 'file' ? vscode.workspace.workspaceFile.fsPath : undefined,
    },
  };
  client = new LanguageClient('asistenteVfp', 'Asistente VFP', serverOptions, clientOptions);

  context.subscriptions.push(
    vscode.commands.registerCommand('asistenteVfp.reindex', async () => {
      if (!client) return;
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Asistente VFP: reindexando' },
        () => client!.sendRequest<{ files: number }>('asistenteVfp/reindex'),
      );
      vscode.window.showInformationMessage(`Asistente VFP: ${result.files} archivos indexados.`);
    }),

    // Lo invoca el CodeLens de subclases y overrides: abre la lista en un peek.
    vscode.commands.registerCommand(
      'asistenteVfp.showLocations',
      async (
        uri: string,
        position: { line: number; character: number },
        locations: { uri: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }[],
      ) => {
        const conv = (x: { line: number; character: number }) => new vscode.Position(x.line, x.character);
        await vscode.commands.executeCommand(
          'editor.action.showReferences',
          vscode.Uri.parse(uri),
          conv(position),
          locations.map((l) => new vscode.Location(vscode.Uri.parse(l.uri), new vscode.Range(conv(l.range.start), conv(l.range.end)))),
        );
      },
    ),
  );

  warnConflictingExtensions();

  await client.start();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}

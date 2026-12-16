// Language servers: the warnings, completions, hovers, definitions, renames
// and formatting of a language come from its own server (rust-analyzer,
// racket-langserver, …), which `peel` runs (src/lsp.rs), and they are
// shown by Monaco's own features: markers, and the providers it asks. This
// file only carries one protocol's shapes to the other's.
//
//   bindServers(monaco, load)   once; load(path) makes sure a file has a model
//   serve({ command, directory, root, language }, onChange)
//       see that `command` is serving the files of Monaco language
//       `language` under `directory`; root is the project's absolute
//       path. Answers "starting", "ready" or "gone" (it is not installed,
//       or it stopped), and calls onChange when that changes.
//   saved(model)   the file was written to disk: some servers check it then

import { api } from "./api.js";

let monaco;
let load = async () => {};
const servers = new Map(); // command and directory -> server
const bound = new Set(); // the languages whose providers are registered

const path = (model) => model.uri.path.slice(1);
const at = (position) => ({ line: position.lineNumber - 1, character: position.column - 1 });
const range = (lsp) => lsp && { startLineNumber: lsp.start.line + 1, startColumn: lsp.start.character + 1, endLineNumber: lsp.end.line + 1, endColumn: lsp.end.character + 1 };
const edit = ({ range: where, newText }) => ({ range: range(where), text: newText });
// MarkupContent, a MarkedString, or a list of them, as Monaco's markdown strings
const markdown = (content) => [content ?? []].flat().map((part) =>
  ({ value: typeof part === "string" ? part : part.language ? `\`\`\`${part.language}\n${part.value}\n\`\`\`` : part.value }));

// LSP's completion kinds by number; Monaco has the same names. Its symbol kinds are LSP's less one.
const KINDS = ["Text", "Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module", "Property", "Unit", "Value",
  "Enum", "Keyword", "Snippet", "Color", "File", "Reference", "Folder", "EnumMember", "Constant", "Struct", "Event", "Operator", "TypeParameter"];

function start({ command, directory, root, language }, onChange) {
  const socket = api.socket("lsp", { cmd: command, cwd: directory });
  const waiting = new Map(); // request id -> what takes the answer
  const opened = new Map(); // model -> its change listener
  let ids = 0;
  // answers whether it went
  const send = (message) => socket.readyState === WebSocket.OPEN && (socket.send(JSON.stringify({ jsonrpc: "2.0", ...message })), true);
  const notify = (method, params) => send({ method, params });
  const uri = (model) => monaco.Uri.file(`${root}/${path(model)}`).toString();
  const document = (model) => ({ uri: uri(model), version: model.getVersionId() });
  const folder = monaco.Uri.file(directory ? `${root}/${directory}` : root).toString();

  const server = {
    directory,
    state: "starting",
    covers: (model) => model.getLanguageId() === language && (!directory || path(model).startsWith(`${directory}/`)),
    // The model's own address, from the server's: null for a file outside the project.
    local(theirs) {
      const file = monaco.Uri.parse(theirs).path;
      return file.startsWith(`${root}/`) ? monaco.Uri.file(file.slice(root.length)) : null;
    },
    request: (method, params) => new Promise((resolve) => {
      waiting.set(++ids, resolve);
      if (!send({ id: ids, method, params })) resolve(null);
    }),
    // A request about a place in a model.
    ask: (method, model, position, more = {}) => server.request(method, { textDocument: { uri: uri(model) }, ...(position && { position: at(position) }), ...more }),
    open(model) {
      if (server.state !== "ready" || !server.covers(model) || opened.has(model)) return;
      notify("textDocument/didOpen", { textDocument: { ...document(model), languageId: language, text: model.getValue() } });
      // the whole text each time: these are small files, and nothing can drift
      opened.set(model, model.onDidChangeContent(() => notify("textDocument/didChange", { textDocument: document(model), contentChanges: [{ text: model.getValue() }] })));
    },
    close(model) {
      if (!opened.has(model)) return;
      opened.get(model).dispose();
      opened.delete(model);
      notify("textDocument/didClose", { textDocument: { uri: uri(model) } });
    },
    saved: (model) => opened.has(model) && notify("textDocument/didSave", { textDocument: { uri: uri(model) } }),
  };

  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "textDocument/publishDiagnostics") {
      const model = monaco.editor.getModel(server.local(message.params.uri));
      if (model) monaco.editor.setModelMarkers(model, command, message.params.diagnostics.map((problem) => ({
        ...range(problem.range),
        message: problem.message,
        severity: [8, 8, 4, 2, 1][problem.severity ?? 1], // error, warning, information, hint
        source: problem.source,
        code: problem.code === undefined ? undefined : String(problem.code?.value ?? problem.code),
        tags: problem.tags,
      })));
    } else if (message.method && "id" in message) {
      // it asks something of the editor: there are no settings, and the rest needs no answer but one
      send({ id: message.id, result: message.method === "workspace/configuration" ? message.params.items.map(() => null) : null });
    } else if ("id" in message) {
      waiting.get(message.id)?.(message.result ?? null);
      waiting.delete(message.id);
    }
  };
  socket.onopen = async () => {
    await server.request("initialize", {
      processId: null,
      rootUri: folder,
      workspaceFolders: [{ uri: folder, name: directory || "project" }],
      capabilities: {
        workspace: { configuration: true, workspaceFolders: true },
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: { tagSupport: { valueSet: [1, 2] } },
          hover: { contentFormat: ["markdown", "plaintext"] },
          completion: { completionItem: { documentationFormat: ["markdown", "plaintext"] } },
          signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"] } },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          definition: {}, references: {}, rename: {}, formatting: {},
        },
      },
    });
    notify("initialized", {});
    server.state = "ready";
    monaco.editor.getModels().forEach(server.open);
    onChange();
  };
  socket.onclose = () => {
    server.state = "gone";
    for (const resolve of waiting.values()) resolve(null);
    for (const model of opened.keys()) monaco.editor.setModelMarkers(model, command, []);
    onChange();
  };
  return server;
}

// The server for a model: of those that cover it, the one deepest in the project.
const serving = (model) => [...servers.values()].filter((server) => server.state === "ready" && server.covers(model))
  .sort((a, b) => b.directory.length - a.directory.length)[0];

// Places in files, for Monaco: those in the project, their files loaded.
async function places(server, found) {
  const list = [found ?? []].flat().map((place) => ({ uri: server.local(place.targetUri ?? place.uri), range: range(place.targetSelectionRange ?? place.range) }));
  const inside = list.filter((place) => place.uri);
  await Promise.all(inside.map((place) => load(place.uri.path.slice(1)).catch(() => {})));
  return inside.filter((place) => monaco.editor.getModel(place.uri));
}

function symbol(found) {
  const where = range(found.range ?? found.location.range);
  return { name: found.name, detail: found.detail ?? "", kind: found.kind - 1, tags: [], range: where, selectionRange: range(found.selectionRange) ?? where, children: (found.children ?? []).map(symbol) };
}

// Monaco asks these of a language; each asks the model's server, in LSP.
function provide(language) {
  const languages = monaco.languages;
  // A provider: ask the model's server `method` at the place (with `more`'s parameters), and shape what it found.
  const provider = (method, shape, more = () => ({})) => async (model, position, ...rest) => {
    const server = serving(model);
    const found = await server?.ask(method, model, position, more(...rest));
    return found ? shape(found, server, model, position) : null;
  };
  languages.registerHoverProvider(language, { provideHover: provider("textDocument/hover", (found) => ({ contents: markdown(found.contents), range: range(found.range) })) });
  languages.registerCompletionItemProvider(language, {
    triggerCharacters: [".", ":"],
    provideCompletionItems: provider("textDocument/completion", (found, server, model, position) => {
      const word = model.getWordUntilPosition(position);
      const typed = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: position.column };
      return { suggestions: (found.items ?? found).map((item) => ({
        label: item.label,
        kind: languages.CompletionItemKind[KINDS[item.kind ?? 1]],
        detail: item.detail,
        documentation: markdown(item.documentation)[0],
        sortText: item.sortText,
        filterText: item.filterText,
        insertText: item.textEdit?.newText ?? item.insertText ?? item.label,
        insertTextRules: item.insertTextFormat === 2 ? languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
        range: range(item.textEdit?.range ?? item.textEdit?.replace) ?? typed,
      })) };
    }),
  });
  languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ["(", ",", " "],
    provideSignatureHelp: provider("textDocument/signatureHelp", (found) => ({
      dispose() {},
      value: {
        activeSignature: found.activeSignature ?? 0,
        activeParameter: found.activeParameter ?? found.signatures[found.activeSignature ?? 0]?.activeParameter ?? 0,
        signatures: found.signatures.map((signature) => ({
          label: signature.label,
          documentation: markdown(signature.documentation)[0],
          parameters: (signature.parameters ?? []).map((parameter) => ({ label: parameter.label, documentation: markdown(parameter.documentation)[0] })),
        })),
      },
    })),
  });
  languages.registerDefinitionProvider(language, { provideDefinition: provider("textDocument/definition", (found, server) => places(server, found)) });
  languages.registerReferenceProvider(language, {
    provideReferences: provider("textDocument/references", (found, server) => places(server, found), () => ({ context: { includeDeclaration: true } })),
  });
  languages.registerRenameProvider(language, {
    provideRenameEdits: provider("textDocument/rename", async (found, server) => {
      // a file's edits come under its address, or as one of a list of documents' changes
      const byFile = [...Object.entries(found.changes ?? {}), ...(found.documentChanges ?? []).filter((change) => change.edits).map((change) => [change.textDocument.uri, change.edits])];
      const inside = byFile.map(([theirs, edits]) => [server.local(theirs), edits]).filter(([resource]) => resource);
      await Promise.all(inside.map(([resource]) => load(resource.path.slice(1)).catch(() => {})));
      return { edits: inside.flatMap(([resource, edits]) => edits.map((change) => ({ resource, versionId: undefined, textEdit: edit(change) }))) };
    }, (newName) => ({ newName })),
  });
  languages.registerDocumentFormattingEditProvider(language, {
    provideDocumentFormattingEdits: async (model, options) => {
      const found = await serving(model)?.ask("textDocument/formatting", model, null, { options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } });
      return (found ?? []).map(edit);
    },
  });
  languages.registerDocumentSymbolProvider(language, {
    provideDocumentSymbols: async (model) => ((await serving(model)?.ask("textDocument/documentSymbol", model)) ?? []).map(symbol),
  });
}

export function bindServers(theMonaco, loader) {
  [monaco, load] = [theMonaco, loader];
  monaco.editor.onDidCreateModel((model) => servers.forEach((server) => server.open(model)));
  monaco.editor.onWillDisposeModel((model) => servers.forEach((server) => server.close(model)));
}

export function serve(config, onChange = () => {}) {
  const key = `${config.command}\0${config.directory}`;
  if (!servers.has(key)) servers.set(key, start(config, onChange));
  if (!bound.has(config.language)) provide(config.language);
  bound.add(config.language);
  return servers.get(key).state;
}

export const saved = (model) => servers.forEach((server) => server.saved(model));

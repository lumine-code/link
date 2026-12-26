const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { Range } = require("lumine");
const filePathForLink = require("../../lib/file-link");

describe("Markdown file links", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  const sourcePath = path.join(__dirname, "../fixtures", "source.md");
  const targetPath = path.join(__dirname, "../fixtures", "text-buffer-tree-sitter.md");
  const encodedPath = path.join(__dirname, "../fixtures", "more", "guide (draft)#1.md");
  let main, provider;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage("language-gfm");
    main = (await lumine.packages.activatePackage("link")).mainModule;
    provider = main.provideHyperclick();
    t.mock.method(lumine.shell, "openExternal", async () => {});
  });

  afterEach(async () => {
    await lumine.workspace.discardEditorWindows();
  });

  async function openEditor(text, filePath = sourcePath) {
    const editor = await lumine.workspace.open(filePath);
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    const mode = editor.getBuffer().getLanguageMode();
    await mode.ready;
    if (text !== undefined) editor.setText(text);
    await mode.atTransactionEnd();
    return editor;
  }

  function query(editor, text, row = 0) {
    const column = editor.lineTextForBufferRow(row).indexOf(text);
    assert.ok(column >= 0);
    return provider.getSuggestionForWord(
      editor,
      text,
      new Range([row, column], [row, column + text.length]),
    );
  }

  for (const [name, markup, word, expectedPath] of [
    ["relative", "[integration](text-buffer-tree-sitter.md)", "tree", targetPath],
    ["parent-relative", "[integration](../text-buffer-tree-sitter.md)", "tree", targetPath],
    [
      "encoded filename and fragment",
      "[draft](more/guide%20(draft)%231.md?raw=1#heading)",
      "guide",
      encodedPath,
    ],
    ["angle destination with spaces", "[draft](<more/guide (draft)%231.md>)", "guide", encodedPath],
    [
      "escaped parentheses",
      String.raw`[draft](more/guide%20\(draft\)%231.md)`,
      "guide",
      encodedPath,
    ],
    [
      "named reference",
      '[integration][tree]\n\n[tree]: text-buffer-tree-sitter.md "Integration"',
      "tree",
      targetPath,
    ],
    [
      "absolute",
      // Quote native separators so Markdown does not read \_ as an escape.
      `[integration](<${targetPath.replace(/\\/g, "\\\\")}>)`,
      "tree",
      targetPath,
    ],
    ["file URL", `[draft](${pathToFileURL(encodedPath).href})`, "guide", encodedPath],
    ["file autolink", `<${pathToFileURL(encodedPath).href}>`, "guide", encodedPath],
  ]) {
    it(`opens a ${name} destination in the editor`, async () => {
      const editor = await openEditor(
        markup,
        name === "parent-relative" ? encodedPath : sourcePath,
      );
      const suggestion = await query(editor, word);
      assert.notEqual(suggestion, undefined);

      await suggestion.callback();

      assert.equal(lumine.workspace.getActiveTextEditor().getPath(), expectedPath);
      assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
    });
  }

  it("uses the source document when another editor and cursor are active", async () => {
    const editor = await openEditor("before\n[integration](text-buffer-tree-sitter.md)");
    editor.setCursorBufferPosition([0, 0]);
    const suggestion = await query(editor, "tree", 1);
    await openEditor("other", encodedPath);

    await suggestion.callback();

    assert.equal(lumine.workspace.getActiveTextEditor().getPath(), targetPath);
    assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 0]);
  });

  it("follows a local link through its editor command", async () => {
    const editor = await openEditor("[integration](text-buffer-tree-sitter.md)");
    editor.setCursorBufferPosition([0, 30]);

    lumine.commands.dispatch(editor.getElement(), "link:open");
    await conditionPromise(() => lumine.workspace.getActiveTextEditor()?.getPath() === targetPath);

    assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
  });

  it("keeps a local link in its detached editor's pane after focus moves to the main window", async (t) => {
    const workspace = lumine.workspace;
    globalThis.attachToDOM(workspace.getElement());
    const editor = await openEditor("[integration](text-buffer-tree-sitter.md)");
    const sourcePane = workspace.paneForItem(editor);
    const detached = await workspace.detachPane(sourcePane);
    const result = Promise.withResolvers();
    t.mock.method(editor, "analyzeSyntax", () => result.promise);
    const opening = lumine.commands.dispatch(editor.getElement(), "link:open");
    try {
      assert.equal(editor.analyzeSyntax.mock.callCount(), 1);
      workspace.getMainWindow().getEditorContainer().getActivePane().activate();
    } finally {
      result.resolve({
        range: [
          [0, 0],
          [0, 41],
        ],
        destination: "text-buffer-tree-sitter.md",
        destinationSyntax: "markdown",
        markdown: true,
      });
    }

    await opening;

    const destination = workspace.paneForURI(targetPath);
    assert.equal(destination, sourcePane);
    assert.equal(destination?.getContainer().getWindow(), detached);
  });

  it("cancels a held Hyperclick open after the source editor leaves its pane", async (t) => {
    const workspace = lumine.workspace;
    const editor = await openEditor("[integration](text-buffer-tree-sitter.md)");
    const source = workspace.paneForItem(editor);
    const suggestion = await query(editor, "tree");
    const completed = Promise.withResolvers();
    const open = t.mock.method(workspace, "open", () => completed.promise);
    const opening = suggestion.callback();
    try {
      await conditionPromise(() => open.mock.callCount() > 0, "local link passed to workspace");
      const [filePath, options] = open.mock.calls.at(-1).arguments;
      assert.equal(filePath, targetPath);
      assert.equal(options.pane, source);
      assert.equal(options.signal.aborted, false);
      source.moveItemToPane(editor, source.splitRight());
      assert.equal(options.signal.aborted, true);
    } finally {
      completed.resolve();
      await opening;
    }
  });

  it("finishes opening when the destination replaces its pending source tab", async () => {
    const workspace = lumine.workspace;
    const editor = await openEditor();
    const source = workspace.paneForItem(editor);
    const suggestion = await query(editor, "tree", 2);
    source.setPendingItem(editor);

    await suggestion.callback();

    const opened = source.itemForURI(targetPath);
    assert.equal(opened?.getPath(), targetPath);
    assert.equal(source.getActiveItem(), opened);
    await conditionPromise(() => editor.isDestroyed(), "pending source editor replaced");
  });

  it("declines prose filenames, unresolved references, and unsafe schemes", async () => {
    const editor = await openEditor(
      '"text-buffer-tree-sitter.md"\n[click][missing]\n[click](javascript:alert(1))',
    );

    assert.equal(await query(editor, "tree"), undefined);
    assert.equal(await query(editor, "missing", 1), undefined);
    assert.equal(await query(editor, "javascript", 2), undefined);
  });

  it("does not resolve relative paths from an unsaved document", async () => {
    const editor = await openEditor("[integration](text-buffer-tree-sitter.md)", null);

    assert.equal(await query(editor, "tree"), undefined);
  });

  for (const destination of ["missing.md", "more"]) {
    it(`warns instead of opening a non-file target: ${destination}`, async (t) => {
      const editor = await openEditor(`[target](${destination})`);
      const suggestion = await query(editor, destination);
      assert.notEqual(suggestion, undefined);
      t.mock.method(lumine.workspace, "open");
      t.mock.method(lumine.notifications, "addWarning", () => {});

      await suggestion.callback();

      assert.equal(lumine.workspace.open.mock.callCount(), 0);
      assert.equal(lumine.notifications.addWarning.mock.callCount(), 1);
      const [message, options] = lumine.notifications.addWarning.mock.calls.at(-1).arguments;
      assert.equal(message, "Unable to open the link.");
      assert.equal(options.dismissable, true);
      assert.ok(options.detail.includes(destination === "more" ? "not a file" : "ENOENT"));
    });
  }

  it("reports an editor opener failure", async (t) => {
    const editor = await openEditor("[integration](text-buffer-tree-sitter.md)");
    const suggestion = await query(editor, "tree");
    t.mock.method(lumine.workspace, "open", async () => {
      throw new Error("opener unavailable");
    });
    t.mock.method(lumine.notifications, "addWarning", () => {});

    await suggestion.callback();

    assert.deepEqual(
      lumine.notifications.addWarning.mock.calls.map((call) => call.arguments),
      [
        [
          "Unable to open the link.",
          {
            detail: "opener unavailable",
            dismissable: true,
          },
        ],
      ],
    );
  });

  it("rejects invalid encodings, remote schemes, and unbased paths", () => {
    for (const destination of [
      "bad%ZZ.md",
      "bad%00.md",
      "https://example.com/guide.md",
      "//example.com/guide.md",
      "javascript:alert(1)",
      "data:text/plain,content",
      "#heading",
    ]) {
      assert.equal(filePathForLink(destination, sourcePath), undefined);
    }
    assert.equal(filePathForLink("guide.md"), undefined);
    assert.equal(filePathForLink(pathToFileURL(targetPath).href), targetPath);
    assert.equal(filePathForLink(targetPath), targetPath);
  });
});

const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Range } = require("lumine");

describe("link hyperclick provider", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let mainModule, hyperclick, provider;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage("language-hyperlink");
    await lumine.packages.activatePackage("language-gfm");
    mainModule = (await lumine.packages.activatePackage("link")).mainModule;
    hyperclick = (await lumine.packages.activatePackage("hyperclick")).mainModule;
    provider = mainModule.provideHyperclick();
    t.mock.method(lumine.shell, "openExternal", async () => {});
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("link");
    await lumine.packages.deactivatePackage("hyperclick");
  });

  async function openEditor(text, name = "hyperclick-links.md", options) {
    const editor = await lumine.workspace.open(name, options);
    const languageMode = editor.getBuffer().getLanguageMode();
    await languageMode.ready;
    editor.setText(text);
    await languageMode.atTransactionEnd();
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

  it("registers its provider through the hyperclick service", () => {
    const registration = hyperclick.registry.registrations.find(
      ({ provider }) => provider.providerName === "link",
    );
    assert.notEqual(registration, undefined);
    assert.equal(registration.provider.priority, 1);
    assert.equal(typeof registration.provider.getSuggestionForWord, "function");
  });

  it("offers the whole URL from its protocol, domain, path, and query words", async () => {
    const url = "https://example.com/path?q=1";
    const editor = await openEditor(`before ${url} after`);
    const expectedRange = new Range([0, 7], [0, 7 + url.length]);

    for (const text of ["https", "example", "path", "q", "1"]) {
      const suggestion = await query(editor, text);
      assert.notEqual(suggestion, undefined);
      assert.deepEqual(suggestion.range, expectedRange);
      assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
      await suggestion.callback();
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [[url]],
      );
      lumine.shell.openExternal.mock.resetCalls();
    }
    assert.equal(await query(editor, "after"), undefined);
  });

  it("opens the offered link when the cursor and active editor point elsewhere", async () => {
    const editor = await openEditor("https://first.example/path https://second.example/path");
    editor.setCursorBufferPosition([0, 35]);
    const suggestion = await query(editor, "first");
    const activeEditor = await openEditor("https://active.example", "active-links.md", {
      split: "right",
    });
    activeEditor.setCursorBufferPosition([0, 9]);
    assert.equal(lumine.workspace.getActiveTextEditor(), activeEditor);

    await suggestion.callback();

    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [["https://first.example/path"]],
    );
    assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 35]);
    assert.deepEqual(activeEditor.getCursorBufferPosition().serialize(), [0, 9]);
  });

  it("declines ordinary text, unresolved Markdown references, and unsupported schemes", async () => {
    const editor = await openEditor(
      "ordinary text\n[click][missing]\n[download](ftp://example.com/file)",
    );

    assert.equal(await query(editor, "ordinary"), undefined);
    assert.equal(await query(editor, "missing", 1), undefined);
    assert.equal(await query(editor, "ftp", 2), undefined);
    assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
  });

  it("resolves a named Markdown reference and underlines its reference name", async () => {
    const editor = await openEditor("[click][here]\n\n[here]: http://example.com");
    const suggestion = await query(editor, "here");

    assert.notEqual(suggestion, undefined);
    assert.deepEqual(suggestion.range, new Range([0, 8], [0, 12]));
    await suggestion.callback();
    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [["http://example.com/"]],
    );
  });

  for (const [form, definition, expected] of [
    ["double-quoted title", 'https://example.com/docs "Documentation"', "https://example.com/docs"],
    ["single-quoted title", "https://example.com/docs 'Documentation'", "https://example.com/docs"],
    ["parenthesized title", "https://example.com/docs (Documentation)", "https://example.com/docs"],
    ["angle destination", "<https://example.com/docs>", "https://example.com/docs"],
    ["escaped angle", String.raw`<https://example.com/a\>b>`, "https://example.com/a%3Eb"],
    [
      "spaces inside angles",
      '<https://example.com/my docs> "Documentation"',
      "https://example.com/my%20docs",
    ],
    [
      "balanced parentheses",
      'https://example.com/a(b(c)) "Documentation"',
      "https://example.com/a(b(c))",
    ],
    [
      "escaped parentheses",
      String.raw`https://example.com/a\(b\) "Documentation"`,
      "https://example.com/a(b)",
    ],
    ["character references", "https://example.com/?a=1&amp;b=2", "https://example.com/?a=1&b=2"],
    ["semicolon reference", "https://example.com/a&semi;b", "https://example.com/a;b"],
    ["numeric reference", "https://example.com/a&#59;b", "https://example.com/a;b"],
    [
      "unknown character reference",
      "https://example.com/?a=&notit;",
      "https://example.com/?a=&notit;",
    ],
    [
      "escaped character reference",
      String.raw`https://example.com/?a=1\&amp;b=2`,
      "https://example.com/?a=1&amp;b=2",
    ],
    [
      "multiline title",
      'https://example.com/docs "Documentation\non another line"',
      "https://example.com/docs",
    ],
  ]) {
    it(`opens only the named reference destination with ${form}`, async () => {
      const editor = await openEditor(`[click][here]\n\n[here]: ${definition}`);
      const suggestion = await query(editor, "here");

      assert.notEqual(suggestion, undefined);
      await suggestion.callback();
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [[expected]],
      );

      lumine.shell.openExternal.mock.resetCalls();
      editor.setCursorBufferPosition([0, 9]);
      await lumine.commands.dispatch(editor.getElement(), "link:open");
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [[expected]],
      );
    });
  }

  it("matches reference labels without case sensitivity and uses the first definition", async () => {
    const editor = await openEditor(
      "[click][HeRe]\n\n[here]: https://first.example\n[HERE]: https://second.example",
    );

    await (await query(editor, "HeRe")).callback();

    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [["https://first.example/"]],
    );
  });

  it("ignores reference-shaped text inside fenced code blocks", async () => {
    const editor = await openEditor(
      "[click][here]\n\n```\n[here]: https://wrong.example\n```\n\n[here]: https://right.example",
    );

    await (await query(editor, "here")).callback();

    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [["https://right.example/"]],
    );
  });

  it("declines malformed or nonexistent named destinations", async () => {
    const editor = await openEditor(
      "[click][here]\n\n[here]: https://example.com/unbalanced(\n[space]: https://example.com/a b",
    );

    assert.equal(await mainModule.urlForLink(editor, "here"), undefined);
    assert.equal(await mainModule.urlForLink(editor, "space"), undefined);
    assert.equal(await mainModule.urlForLink(editor, "missing"), undefined);
  });

  it("does not resolve a reference defined only inside an injected Markdown code fence", async () => {
    const editor = await openEditor(
      "[click][here]\n\n```markdown\n[here]: https://wrong.example\n```",
    );

    assert.equal(await mainModule.urlForLink(editor, "here"), undefined);
    assert.equal(await query(editor, "here"), undefined);
  });

  it("normalizes spacing in reference labels", async () => {
    const editor = await openEditor(
      "[click][some docs]\n\n[some   docs]: https://example.com/docs",
    );

    assert.equal(await mainModule.urlForLink(editor, "some docs"), "https://example.com/docs");
  });

  for (const [context, definition] of [
    ["ordinary indentation", '   [here]: https://example.com/docs "Title"'],
    ["a list container", '- container\n\n    [here]: https://example.com/docs "Title"'],
  ]) {
    it(`resolves reference definitions with ${context}`, async () => {
      const editor = await openEditor(`[click][here]\n\n${definition}`);

      await (await query(editor, "here")).callback();

      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [["https://example.com/docs"]],
      );
    });
  }

  it("waits for the current destination while its syntax tree is pending", async () => {
    const editor = await openEditor("[click][here]\n\n[here]: https://old.example");
    editor.setText('[click][here]\n\n[here]: <https://new.example/my docs> "New title"');

    assert.equal(await mainModule.urlForLink(editor, "here"), "https://new.example/my%20docs");
  });

  it("resolves destination escapes when syntax nodes are unavailable", async (t) => {
    const editor = await openEditor(String.raw`[click][here]

[here]: https://example.com/a\(b\) "Documentation"`);
    t.mock.method(editor.getBuffer().getLanguageMode(), "getSyntaxNodeAtPosition", () => null);

    assert.equal(await mainModule.urlForLink(editor, "here"), "https://example.com/a(b)");
    assert.equal(await mainModule.urlForLink(editor, "missing"), undefined);
    assert.equal(
      await mainModule.urlForLink(editor, "https://example.com/plain"),
      "https://example.com/plain",
    );
  });

  it("preserves mailto links recognized by the Markdown grammar", async () => {
    const editor = await openEditor("<mailto:hello@example.com>");
    const suggestion = await query(editor, "hello");

    assert.notEqual(suggestion, undefined);
    assert.deepEqual(suggestion.range, new Range([0, 1], [0, 25]));
    await suggestion.callback();
    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [["mailto:hello@example.com"]],
    );
  });

  for (const [kind, url, decoded] of [
    [
      "character references",
      "https://example.com/?a=1&amp;b=2&copy;=3",
      "https://example.com/?a=1&b=2%C2%A9=3",
    ],
    [
      "backslash escapes",
      String.raw`https://example.com/?find=\*value`,
      "https://example.com/?find=*value",
    ],
  ]) {
    it(`preserves literal ${kind} in bare URLs and angle autolinks`, async () => {
      for (const text of [url, `<${url}>`]) {
        const editor = await openEditor(text);
        const suggestion = await query(editor, "example");
        assert.notEqual(suggestion, undefined);
        await suggestion.callback();
        assert.deepEqual(
          lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
          [[url]],
        );
        lumine.shell.openExternal.mock.resetCalls();
      }
    });

    it(`decodes ${kind} in an inline Markdown destination`, async () => {
      const editor = await openEditor(`[site](${url})`);
      const suggestion = await query(editor, "example");
      assert.notEqual(suggestion, undefined);
      await suggestion.callback();
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [[decoded]],
      );
    });
  }

  it("reports a browser failure through the existing link warning", async (t) => {
    const editor = await openEditor("https://example.com");
    const suggestion = await query(editor, "example");
    lumine.shell.openExternal.mock.mockImplementation(async () => {
      throw new Error("browser unavailable");
    });
    t.mock.method(lumine.notifications, "addWarning", () => {});

    await suggestion.callback();

    assert.deepEqual(
      lumine.notifications.addWarning.mock.calls.map((call) => call.arguments),
      [
        [
          "Unable to open the link.",
          {
            detail: "browser unavailable",
            dismissable: true,
          },
        ],
      ],
    );
  });

  it("follows its registered link through the keyboard hyperclick command", async () => {
    const editor = await openEditor("https://example.com");
    editor.setCursorBufferPosition([0, 9]);

    await lumine.commands.dispatch(editor.getElement(), "hyperclick:confirm-cursor");
    await conditionPromise(() => lumine.shell.openExternal.mock.callCount() === 1);

    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [["https://example.com/"]],
    );
    assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 9]);
  });

  it("removes its displayed link and cached callback when the package deactivates", async () => {
    const editor = await openEditor("https://example.com");
    const controller = hyperclick.editors.get(editor);
    const suggestion = await controller.lookup(new Range([0, 8], [0, 15]));
    assert.equal(suggestion.provider.providerName, "link");
    assert.equal(controller.markers.length, 1);

    await lumine.packages.deactivatePackage("link");

    assert.equal(
      hyperclick.registry.registrations.some(({ provider }) => provider.providerName === "link"),
      false,
    );
    assert.equal(controller.suggestion, null);
    assert.deepEqual(controller.markers, []);
    assert.equal(await controller.confirm(suggestion), false);
    assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
  });
});

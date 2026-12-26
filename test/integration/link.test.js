const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("link package", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  beforeEach(async (t) => {
    await lumine.packages.activatePackage("language-hyperlink");
    await lumine.packages.activatePackage("language-gfm");

    const activationPromise = lumine.packages.activatePackage("link");
    await lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "link:open");
    const pack = await activationPromise;
    t.mock.method(pack.mainModule, "openLink");
  });

  describe("when opening a link from the context menu", () => {
    let popup;

    beforeEach((t) => {
      const workspaceElement = lumine.workspace.getElement();
      workspaceElement.style.width = "800px";
      workspaceElement.style.height = "300px";
      globalThis.attachToDOM(workspaceElement);
      t.mock.method(lumine.shell, "openExternal", async () => {});
    });

    afterEach(() => popup?.close({ cancelled: true }));

    async function openEditor(text, name = "sample.md", options) {
      const editor = await lumine.workspace.open(name, options);
      const languageMode = editor.getBuffer().getLanguageMode();
      await languageMode.ready;
      editor.setText(text);
      await languageMode.atTransactionEnd();
      editor.getElement().getComponent().updateSync();
      return editor;
    }

    async function openLinkAt(editor, bufferPosition, characterOffset = 0.2) {
      const element = editor.getElement();
      const component = element.getComponent();
      component.updateSync();
      await editor.getBuffer().getLanguageMode().refresh?.();
      component.updateSync();
      const screenPosition = editor.screenPositionForBufferPosition(bufferPosition);
      const pixelPosition = element.pixelPositionForBufferPosition(bufferPosition);
      const linesRect = component.refs.lineTiles.getBoundingClientRect();
      const target = element.querySelector(
        `[data-screen-row="${screenPosition.row}"] .syntax--markup.syntax--underline.syntax--link`,
      );
      assert.notEqual(target, null);
      popup = lumine.contextMenu.showForEvent({
        target,
        clientX:
          linesRect.left + pixelPosition.left + component.getBaseCharacterWidth() * characterOffset,
        clientY: linesRect.top + pixelPosition.top + component.getLineHeight() / 2,
      });
      const item = popup.rootList.items.find((item) => item.template.command === "link:open");
      assert.notEqual(item, undefined);
      const openLink = lumine.packages.getActivePackage("link").mainModule.openLink;
      const previousCalls = openLink.mock.callCount();
      item.element.click();
      await conditionPromise(
        () => openLink.mock.callCount() > previousCalls,
        "context-menu command dispatch",
      );
      await openLink.mock.calls.at(-1).result;
    }

    it("opens the clicked link while preserving a cursor elsewhere, then uses the cursor for commands", async () => {
      const editor = await openEditor("before\nhttps://github.com\nhttps://example.com");
      editor.setCursorBufferPosition([0, 0]);
      await openLinkAt(editor, [1, 9]);
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [["https://github.com/"]],
      );
      assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 0]);

      lumine.shell.openExternal.mock.resetCalls();
      editor.setCursorBufferPosition([2, 9]);
      await openLinkAt(editor, [1, 9]);
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [["https://github.com/"]],
      );
      assert.deepEqual(editor.getCursorBufferPosition().serialize(), [2, 9]);

      lumine.shell.openExternal.mock.resetCalls();
      await lumine.commands.dispatch(editor.getElement(), "link:open");
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [["https://example.com/"]],
      );
    });

    it("opens a link in the clicked editor when another editor is active", async () => {
      const clickedEditor = await openEditor("before\nhttps://github.com", "clicked.md");
      clickedEditor.setCursorBufferPosition([0, 0]);
      const activeEditor = await openEditor("https://example.com", "active.md", { split: "right" });
      activeEditor.setCursorBufferPosition([0, 9]);
      assert.equal(lumine.workspace.getActiveTextEditor(), activeEditor);

      await openLinkAt(clickedEditor, [1, 9]);
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [["https://github.com/"]],
      );
      assert.deepEqual(clickedEditor.getCursorBufferPosition().serialize(), [0, 0]);
      assert.deepEqual(activeEditor.getCursorBufferPosition().serialize(), [0, 9]);
    });

    it("opens a scrolled link when clicking the right half of its final character", async () => {
      const prefix = Array.from({ length: 30 }, (_, index) => `row ${index}`).join("\n");
      const editor = await openEditor(`${prefix}\nhttps://github.com\nafter`);
      editor.setCursorBufferPosition([0, 0]);
      const element = editor.getElement();
      const component = element.getComponent();
      element.setScrollTop(component.getLineHeight() * 28);
      component.updateSync();
      assert.ok(element.getScrollTop() > 0);

      await openLinkAt(editor, [30, "https://github.com".length - 1], 0.75);
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [["https://github.com/"]],
      );
      assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 0]);
    });
  });

  describe("when the cursor is on a link", () => {
    it("does not borrow an active editor for an explicit non-editor target", async (t) => {
      const editor = await lumine.workspace.open("sample.md");
      const languageMode = editor.getBuffer().getLanguageMode();
      await languageMode.ready;
      editor.setText("https://example.com");
      await languageMode.atTransactionEnd();
      editor.setCursorBufferPosition([0, 8]);
      const main = lumine.packages.getActivePackage("link").mainModule;
      t.mock.method(main, "openUrl", async () => {});

      await main.openLink({ target: lumine.workspace.getElement() });

      assert.equal(main.openUrl.mock.callCount(), 0);
      assert.equal(lumine.commands.canDispatch(editor.getElement(), "link:open"), true);
      assert.equal(lumine.commands.canDispatch(lumine.workspace.getElement(), "link:open"), false);
    });

    it("opens the link using the 'open' command", async (t) => {
      await lumine.workspace.open("sample.md");

      const editor = lumine.workspace.getActiveTextEditor();
      let languageMode = editor.getBuffer().getLanguageMode();
      await languageMode.ready;
      editor.setText("// http://github.com ");
      await languageMode.atTransactionEnd();

      t.mock.method(lumine.shell, "openExternal", () => {});
      await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");
      assert.equal(lumine.shell.openExternal.mock.callCount(), 0);

      editor.setCursorBufferPosition([0, 4]);
      await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");

      assert.ok(lumine.shell.openExternal.mock.callCount() > 0);
      assert.equal(lumine.shell.openExternal.mock.calls[0].arguments[0], "http://github.com/");

      lumine.shell.openExternal.mock.resetCalls();
      editor.setCursorBufferPosition([0, 8]);
      await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");

      assert.ok(lumine.shell.openExternal.mock.callCount() > 0);
      assert.equal(lumine.shell.openExternal.mock.calls[0].arguments[0], "http://github.com/");

      lumine.shell.openExternal.mock.resetCalls();
      editor.setCursorBufferPosition([0, 20]);
      await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");

      assert.ok(lumine.shell.openExternal.mock.callCount() > 0);
      assert.equal(lumine.shell.openExternal.mock.calls[0].arguments[0], "http://github.com/");
    });

    // No spec for a `lumine:` URL: neither `tree-sitter-markdown` nor
    // `tree-sitter-hyperlink` tokenizes one as a link, so `link:open` never
    // sees it. Restoring this needs the hyperlink grammar to recognise the
    // scheme first.

    describe("when the cursor is on a [name][url-name] style markdown link", () =>
      it("opens the named url", async (t) => {
        await lumine.workspace.open("README.md");

        const editor = lumine.workspace.getActiveTextEditor();
        let languageMode = editor.getBuffer().getLanguageMode();
        await languageMode.ready;

        editor.setText(`\
you should [click][here]
you should not [click][her]

[here]: http://github.com\
`);
        // Allow for time for injections to populate
        await languageMode.atTransactionEnd();

        t.mock.method(lumine.shell, "openExternal", () => {});
        editor.setCursorBufferPosition([0, 0]);
        await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");
        assert.equal(lumine.shell.openExternal.mock.callCount(), 0);

        editor.setCursorBufferPosition([0, 19]);
        await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");

        assert.ok(lumine.shell.openExternal.mock.callCount() > 0);
        assert.equal(lumine.shell.openExternal.mock.calls[0].arguments[0], "http://github.com/");

        lumine.shell.openExternal.mock.resetCalls();
        editor.setCursorBufferPosition([1, 24]);
        await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");

        assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
      }));

    it("does not open non-HTTP(S) links", async (t) => {
      await lumine.workspace.open("sample.md");

      const editor = lumine.workspace.getActiveTextEditor();
      editor.setText("// ftp://github.com\n");

      t.mock.method(lumine.shell, "openExternal", () => {});
      await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");
      assert.equal(lumine.shell.openExternal.mock.callCount(), 0);

      editor.setCursorBufferPosition([0, 5]);
      await lumine.commands.dispatch(lumine.views.getView(editor), "link:open");

      assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
    });
  });
});

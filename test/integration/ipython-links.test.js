const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Range } = require("lumine");

const URL =
  "https://dot.ca.gov/-/media/dot-media/programs/engineering/documents/structureconstruction/201906-sc-trenchingshoring-a11y.pdf";
const LINK_SCOPE = "markup.underline.link.hyperlink";

describe("links in IPython strings", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let main, editor, popup;

  beforeEach(async (t) => {
    for (const name of ["language-hyperlink", "language-python", "language-ipython", "link"])
      await lumine.packages.activatePackage(name);
    main = lumine.packages.getActivePackage("link").mainModule;
    t.mock.method(lumine.shell, "openExternal", async () => {});
  });

  afterEach(() => {
    popup?.close({ cancelled: true });
    popup = null;
    editor?.destroy();
  });

  async function openString(
    contents = String.raw`opis \href{${URL}}{Caltrans, Trenching and Shoring Manual, rozdział 8}.`,
  ) {
    editor = await lumine.workspace.open("links.ipy");
    editor.setText(`doc.x(r'''\n${contents}\n''')`);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    await editor.whenGrammarSettled();
    return editor;
  }

  function position(text) {
    const column = editor.lineTextForBufferRow(1).indexOf(text);
    assert.ok(column >= 0);
    return [1, column];
  }

  function urlRange(url = URL) {
    const start = position(url);
    return new Range(start, [start[0], start[1] + url.length]);
  }

  it("scopes and opens only the href destination, excluding braces and the label", async () => {
    await openString();
    const range = urlRange();
    const target = await main.targetAtPosition(editor, position("dot.ca.gov"));
    assert.deepEqual(target, { range, url: URL });
    assert.ok(
      editor.scopeDescriptorForBufferPosition(range.start).getScopesArray().includes(LINK_SCOPE),
    );
    assert.ok(
      !editor.scopeDescriptorForBufferPosition(range.end).getScopesArray().includes(LINK_SCOPE),
    );
    assert.equal(await main.targetAtPosition(editor, range.end), undefined);
    assert.ok(
      !editor
        .scopeDescriptorForBufferPosition(position("Caltrans"))
        .getScopesArray()
        .includes(LINK_SCOPE),
    );
    assert.equal(await main.targetAtPosition(editor, position("Caltrans")), undefined);

    editor.setCursorBufferPosition(position("pdf"));
    await lumine.commands.dispatch(editor.getElement(), "link:open");
    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [[URL]],
    );

    lumine.shell.openExternal.mock.resetCalls();
    editor.setCursorBufferPosition(position("Caltrans"));
    await lumine.commands.dispatch(editor.getElement(), "link:open");
    assert.equal(lumine.shell.openExternal.mock.callCount(), 0);
  });

  it("offers the same destination and exact range through hyperclick", async () => {
    await openString();
    const provider = main.provideHyperclick();
    for (const word of ["https", "dot", "structureconstruction", "pdf"]) {
      const start = position(word);
      const suggestion = await provider.getSuggestionForWord(
        editor,
        word,
        new Range(start, [start[0], start[1] + word.length]),
      );
      assert.notEqual(suggestion, undefined);
      assert.deepEqual(suggestion.range, urlRange());
      await suggestion.callback();
      assert.deepEqual(
        lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
        [[URL]],
      );
      lumine.shell.openExternal.mock.resetCalls();
    }
  });

  it("opens the right-clicked wrapped URL while preserving a cursor elsewhere", async (t) => {
    const workspace = lumine.workspace.getElement();
    workspace.style.width = "560px";
    workspace.style.height = "300px";
    globalThis.attachToDOM(workspace);
    await openString();
    editor.update({ softWrapped: true, softWrapMaxColumn: 44 });
    editor.setCursorBufferPosition([0, 0]);
    const element = editor.getElement();
    const component = element.getComponent();
    component.updateSync();
    await editor.languageMode.refresh?.();
    const clickedPosition = position("pdf");
    editor.scrollToBufferPosition(clickedPosition, { mode: "nearest" });
    let target, clientX, clientY;
    await conditionPromise(() => {
      component.updateSync();
      const { row } = editor.screenPositionForBufferPosition(clickedPosition);
      target = element.querySelector(
        `[data-screen-row="${row}"]:not([data-off-screen]) .syntax--markup.syntax--underline.syntax--link`,
      );
      if (!target) return false;

      // Click inside the actual visible part of the rendered token.
      const token = target.getBoundingClientRect();
      const viewport = component.refs.scrollContainer.getBoundingClientRect();
      const left = Math.max(token.left, viewport.left);
      const right = Math.min(token.right, viewport.right);
      const top = Math.max(token.top, viewport.top);
      const bottom = Math.min(token.bottom, viewport.bottom);
      if (left >= right || top >= bottom) return false;
      clientX = (left + right) / 2;
      clientY = (top + bottom) / 2;
      return true;
    }, "wrapped URL is painted at its current visible position");
    assert.ok(
      editor.screenPositionForBufferPosition(clickedPosition).row >
        editor.screenPositionForBufferPosition(urlRange().start).row,
    );
    assert.notEqual(target, null);
    popup = lumine.contextMenu.showForEvent({
      target,
      clientX,
      clientY,
    });
    const item = popup.rootList.items.find((item) => item.template.command === "link:open");
    assert.notEqual(item, undefined);
    t.mock.method(main, "openLink");
    item.element.click();
    await conditionPromise(
      () => main.openLink.mock.callCount() > 0,
      "context-menu command dispatch",
    );
    await main.openLink.mock.calls.at(-1).result;
    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [[URL]],
    );
    assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 0]);
  });

  it("updates the destination after inserting and removing a TeX label", async () => {
    await openString(URL);
    const end = urlRange().end;
    editor.getBuffer().insert(end, "}{Caltrans");
    await editor.languageMode.atTransactionEnd();
    assert.deepEqual(await main.targetAtPosition(editor, position("dot.ca.gov")), {
      range: urlRange(),
      url: URL,
    });
    editor.getBuffer().delete(new Range(end, end.translate([0, "}{Caltrans".length])));
    await editor.languageMode.atTransactionEnd();
    assert.deepEqual(await main.targetAtPosition(editor, position("dot.ca.gov")), {
      range: urlRange(),
      url: URL,
    });
  });

  it("preserves percent-encoded braces in the URL", async () => {
    const url = "https://example.com/%7Bdocument%7D.pdf?filter=%7Bvalue%7D";
    await openString(String.raw`\href{${url}}{Document}`);
    assert.deepEqual(await main.targetAtPosition(editor, position("example")), {
      range: urlRange(url),
      url,
    });
  });

  it("preserves literal character references in a Python URL", async () => {
    const url = "https://example.com/?a=1&amp;b=2&copy;=3";
    await openString(url);
    editor.setCursorBufferPosition(position("example"));
    await lumine.commands.dispatch(editor.getElement(), "link:open");
    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [[url]],
    );
  });

  it("preserves a literal backslash escape in a Python URL query", async () => {
    const url = String.raw`https://example.com/?find=\*value`;
    await openString(url);
    editor.setCursorBufferPosition(position("example"));
    await lumine.commands.dispatch(editor.getElement(), "link:open");
    assert.deepEqual(
      lumine.shell.openExternal.mock.calls.map((call) => call.arguments),
      [[url]],
    );
  });
});

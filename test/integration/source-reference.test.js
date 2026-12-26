const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { TextBuffer } = require("lumine");

function giant(text = "x") {
  let source = TextBuffer.createTextSnapshot(text.repeat(65536));
  for (let i = 0; i < 14; i++) source = source.replace(source.length, source.length, source);
  return source;
}

describe("Bounded source link resolution", () => {
  let buffer, reference, target, ReferenceScanner, run, main;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("link")).mainModule;
    ({ reference, target } = require("../../lib/syntax-analysis"));
    ({ ReferenceScanner, run } = require("../../lib/source-reference"));
    buffer = new TextBuffer();
  });
  afterEach(() => buffer.destroy());
  const context = (buffer, root = null) => ({
    getBuffer: () => buffer,
    getGrammar: () => ({ scopeName: "source.gfm" }),
    getSyntaxNodeAtBufferPosition: () => root,
  });

  it("finds a reference after a giant unrelated line and ignores a giant unused title", async (t) => {
    const body = giant();
    let source = body.replace(body.length, body.length, '\n[docs]: https://example.com "');
    source = source
      .replace(source.length, source.length, body)
      .replace(source.length + body.length, source.length + body.length, '"');
    buffer.setTextInRange(buffer.getRange(), source);
    t.mock.method(buffer, "getText", () => {
      throw new Error("Whole document string");
    });
    t.mock.method(buffer, "getTextInRange", () => {
      throw new Error("Whole reference line string");
    });
    assert.equal(await reference(context(buffer), { name: "docs" }), "https://example.com");
  });

  it("preserves angle, escape, balanced-parenthesis and title-prefix rules", async () => {
    const fixtures = [
      ['<https://example.com/my docs> "title"', "<https://example.com/my docs>"],
      [String.raw`<https://example.com/a\>b> trailing`, String.raw`<https://example.com/a\>b>`],
      [String.raw`https://example.com/a\(b\) "title"`, String.raw`https://example.com/a\(b\)`],
      ["https://example.com/a(b(c)d) ('title')", "https://example.com/a(b(c)d)"],
      ["https://example.com/a(b", undefined],
      ["https://example.com/a)b", undefined],
      ["https://example.com/a trailing", undefined],
      ["<https://example.com/<bad>>", undefined],
    ];
    for (const [text, expected] of fixtures) {
      const scanner = new ReferenceScanner(TextBuffer.createTextSnapshot(`[name]: ${text}`));
      assert.equal(await run(scanner.find("name"), () => {}), expected, text);
    }
    const scanner = new ReferenceScanner(
      TextBuffer.createTextSnapshot(" [Some\r\n docs]:\r\n\thttps://example.com\r\n"),
    );
    assert.equal(await run(scanner.find("some docs"), () => {}), "https://example.com");
  });

  it("declines complete oversized destinations and query labels without truncating them", async (t) => {
    buffer.setTextInRange(buffer.getRange(), giant().replace(0, 0, "[name]: https://example.com/"));
    assert.equal(await reference(context(buffer), { name: "name" }), undefined);
    const source = buffer.getTextSnapshot();
    const ctx = { ...context(buffer), bufferRangeForScopeAtPosition: () => buffer.getRange() };
    assert.equal(await target(ctx, { position: { row: 0, column: 12 } }), null);
    assert.equal(buffer.getTextSnapshot().equals(source), true);
    const editor = {
      getGrammar: () => ({ scopeName: "source.gfm" }),
      analyzeSyntax: t.mock.fn(),
    };
    assert.equal(await main.urlForLink(editor, "x".repeat(65537)), undefined);
    assert.equal(await main.linkForName(editor, "x".repeat(4097)), undefined);
    assert.equal(editor.analyzeSyntax.mock.callCount(), 0);
  });

  it("uses indexed children and a disposable cursor rather than eager descendant arrays or node.text", async () => {
    buffer.setText("[other] [docs] https://example.com");
    const name = (startIndex, endIndex) => ({
      type: "link_label",
      startIndex,
      endIndex,
      get text() {
        throw new Error("Unbounded native text");
      },
    });
    const destination = {
      type: "link_destination",
      startIndex: 15,
      endIndex: buffer.getLength(),
      get text() {
        throw new Error("Unbounded destination");
      },
    };
    const definitions = Array.from({ length: 12000 }, (_, index) => ({
      type: "link_reference_definition",
      namedChildCount: 2,
      namedChild: (child) => (child ? destination : index === 11999 ? name(8, 14) : name(0, 7)),
      get namedChildren() {
        throw new Error("Eager children");
      },
    }));
    let disposed = false;
    const root = {
      type: "document",
      descendantsOfType() {
        throw new Error("Eager reference array");
      },
      walk() {
        let index = -1;
        return {
          get currentNode() {
            return index < 0 ? root : definitions[index];
          },
          gotoFirstChild() {
            if (index < 0) {
              index = 0;
              return true;
            }
            return false;
          },
          gotoNextSibling() {
            if (index >= 0 && index < definitions.length - 1) {
              index++;
              return true;
            }
            return false;
          },
          gotoParent() {
            if (index >= 0) {
              index = -1;
              return true;
            }
            return false;
          },
          delete() {
            disposed = true;
          },
        };
      },
    };
    assert.equal(await reference(context(buffer, root), { name: "docs" }), "https://example.com");
    assert.equal(disposed, true);
  });

  it("reads bounded native URI spans and never evaluates node.text", async () => {
    buffer.setText("<https://example.com>");
    const node = {
      type: "uri_autolink",
      startIndex: 0,
      endIndex: buffer.getLength(),
      get text() {
        throw new Error("Native text getter");
      },
    };
    const ctx = {
      ...context(buffer, node),
      bufferRangeForScopeAtPosition: () => buffer.getRange(),
    };
    assert.equal(
      (await target(ctx, { position: { row: 0, column: 5 } })).destination,
      "<https://example.com>",
    );
    buffer.setTextInRange(buffer.getRange(), giant());
    node.endIndex = buffer.getLength();
    assert.equal(await target(ctx, { position: { row: 0, column: 5 } }), null);
  });

  it("cancels whitespace-heavy fallback work when the source request is superseded", async () => {
    buffer.setTextInRange(buffer.getRange(), giant(" ").replace(0, 0, "[some "));
    const controller = new AbortController(),
      ctx = { ...context(buffer), signal: controller.signal };
    const pending = reference(ctx, { name: "some docs" });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  });

  it("keeps escaped destinations within cooperative scan steps", () => {
    const text = "https://example.com/" + String.raw`\/`.repeat(16000);
    const iterator = new ReferenceScanner(TextBuffer.createTextSnapshot(text)).destination(
      0,
      text.length,
    );
    let steps = 0,
      item;
    do {
      item = iterator.next();
      if (!item.done) steps++;
    } while (!item.done);
    assert.equal(item.value, text);
    assert.ok(steps > 10);
  });
});

const { Range } = require("lumine");
const path = require("node:path");

describe("Link requests across asynchronous changes", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let main, editor, release;
  const target = () => ({
    range: [
      [0, 0],
      [0, 20],
    ],
    destination: "https://example.com/",
    markdown: false,
  });
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("link")).mainModule;
    editor = await lumine.workspace.open();
    editor.setText("https://example.com/");
    editor.setCursorBufferPosition([0, 2]);
    spyOn(main, "openTarget").and.resolveTo();
  });
  afterEach(() => {
    release?.(null);
    editor.destroy();
  });
  it("cancels only the superseded hover while another lookup uses the same editor", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const stale = Promise.withResolvers();
    const live = Promise.withResolvers();
    const analyze = spyOn(editor, "analyzeSyntax").and.returnValues(stale.promise, live.promise);
    const provider = main.provideHyperclick();
    const range = new Range([0, 8], [0, 15]);
    const lookup = (signal) => provider.getSuggestionForWord(editor, "example", range, { signal });
    const pending = lookup(first.signal);
    const sibling = lookup(second.signal);
    try {
      first.abort();
      expect(analyze.calls.first().args[3].signal.aborted).toBeTrue();
      expect(analyze.calls.mostRecent().args[3].signal.aborted).toBeFalse();
      expect(await pending).toBeUndefined();
      expect(await lookup(first.signal)).toBeUndefined();
      expect(analyze).toHaveBeenCalledTimes(2);
      live.resolve(target());
      const suggestion = await sibling;
      await suggestion.callback();
      expect(main.openTarget).toHaveBeenCalledTimes(1);
    } finally {
      stale.reject(new Error("Late syntax failure"));
      live.resolve(null);
    }
  });

  it("releases a hover when the link generation deactivates during analysis", async () => {
    const analysis = Promise.withResolvers();
    const analyze = spyOn(editor, "analyzeSyntax").and.returnValue(analysis.promise);
    const lookup = main
      .provideHyperclick()
      .getSuggestionForWord(editor, "example", new Range([0, 8], [0, 15]), {
        signal: new AbortController().signal,
      });
    try {
      await lumine.packages.deactivatePackage("link");
      expect(analyze.calls.first().args[3].signal.aborted).toBeTrue();
      expect(await lookup).toBeUndefined();
    } finally {
      analysis.resolve(target());
    }
  });
  it("does not open an answer belonging to a deactivated generation", async () => {
    spyOn(editor, "analyzeSyntax").and.returnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const pending = main.openLink();
    await lumine.packages.deactivatePackage("link");
    release(target());
    await pending;
    expect(main.openTarget).not.toHaveBeenCalled();
  });
  it("does not retry at an old coordinate after the buffer changes", async () => {
    const query = spyOn(editor, "analyzeSyntax").and.returnValues(
      new Promise((resolve) => {
        release = resolve;
      }),
      Promise.resolve(target()),
    );
    const pending = main.openLink();
    editor.setText("different content");
    release(null);
    await pending;
    expect(query).toHaveBeenCalledTimes(1);
    expect(main.openTarget).not.toHaveBeenCalled();
  });
  it("does not open a local target after ownership changes during its filesystem check", async () => {
    main.openTarget.and.callThrough();
    const open = spyOn(lumine.workspace, "open").and.resolveTo();
    let current = true;
    const pending = main.openTarget(
      { filePath: path.join(__dirname, "fixtures/source.md") },
      { ...main.captureRequest(editor), isCurrent: () => current },
    );
    current = false;
    await pending;
    expect(open).not.toHaveBeenCalled();
  });
  it("retires an already offered hyperclick callback when the provider deactivates", async () => {
    spyOn(editor, "analyzeSyntax").and.resolveTo(target());
    const provider = main.provideHyperclick();
    const suggestion = await provider.getSuggestionForWord(
      editor,
      "example",
      new Range([0, 0], [0, 7]),
    );
    expect(suggestion).toBeDefined();
    await lumine.packages.deactivatePackage("link");
    await lumine.packages.activatePackage("link");
    await suggestion.callback();
    expect(main.openTarget).not.toHaveBeenCalled();
  });

  it("retires an offered browser link when its source leaves the captured pane", async () => {
    spyOn(editor, "analyzeSyntax").and.resolveTo(target());
    const suggestion = await main
      .provideHyperclick()
      .getSuggestionForWord(editor, "example", new Range([0, 8], [0, 15]));
    const pane = lumine.workspace.paneForItem(editor);
    pane.moveItemToPane(editor, pane.splitRight());
    await suggestion.callback();
    expect(main.openTarget).not.toHaveBeenCalled();
  });
});

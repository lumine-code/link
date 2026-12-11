const { stat } = require("node:fs/promises");
const path = require("node:path");
const { CompositeDisposable, Disposable, Range, SourceRequest, waitWithSignal } = require("lumine");
const filePathForLink = require("./file-link");
const { MAX_LABEL, MAX_DESTINATION } = require("./link-limits");

module.exports = {
  provideHyperclick() {
    const owner = this.requestOwner;
    return {
      priority: 1,
      providerName: "link",
      getSuggestionForWord: async (editor, _text, range, { signal } = {}) => {
        if (!owner || owner.signal.aborted || signal?.aborted || editor.isDestroyed()) return;
        const request = this.captureRequest(editor, owner);
        if (!request.isCurrent()) return;
        // A hover owns only its analysis. Following a confirmed link has
        // its own lifetime tied to the source presentation and package.
        const lookup = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
        const target = await this.targetAtPosition(editor, range.start, { signal: lookup });
        if (!target || lookup.aborted || !request.isCurrent()) return;
        return {
          range: target.range,
          callback: () => (request.isCurrent() ? this.openTarget(target, request) : undefined),
        };
      },
    };
  },

  provideBackgroundTips() {
    return {
      packageName: "link",
      tips: [
        "You can follow the link under the cursor with {{ 'link:open' | keystroke }}; web links open in the browser and Markdown file links open in the editor.",
      ],
    };
  },

  activate() {
    this.deactivate();
    this.requestOwner = new AbortController();
    this.commandDisposable = lumine.commands.add("lumine-text-editor:not([mini])", "link:open", {
      description: "Open the clicked link or the link under the cursor in the browser or editor.",
      isAvailable: ({ target }) => {
        const editor = lumine.workspace.getTextEditorForElement(target, { includeMini: false });
        return Boolean(editor && editor.getGrammar() !== lumine.grammars.nullGrammar);
      },
      didDispatch: (event) => this.openLink(event),
    });
    this.contextMenuDisposable = lumine.contextMenu.add({
      "lumine-text-editor:not([mini]) .syntax--markup.syntax--underline.syntax--link": [
        {
          label: "Open Link",
          command: "link:open",
          group: "navigation",
          order: 10,
          created(event) {
            if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
            const element = event.target.closest("lumine-text-editor:not([mini])");
            const editor = element.getModel();
            const screenPosition = element.getComponent().screenPositionForMouseEvent(event);
            this.commandDetail = {
              bufferPosition: editor.bufferPositionForScreenPosition(screenPosition),
            };
          },
        },
      ],
    });
  },

  deactivate() {
    this.requestOwner?.abort();
    this.requestOwner = null;
    this.commandDisposable?.dispose();
    this.contextMenuDisposable?.dispose();
    this.commandDisposable = this.contextMenuDisposable = null;
  },

  async openLink(event) {
    const editor = event?.target
      ? lumine.workspace.getTextEditorForElement(event.target, { includeMini: false })
      : lumine.workspace.getActiveTextEditor();
    if (editor == null) return;

    const request = this.captureRequest(editor, this.requestOwner, event?.context);
    if (!request.isCurrent()) return;

    const bufferPosition = event?.detail?.bufferPosition ?? editor.getCursorBufferPosition();
    let target = await this.targetAtPosition(editor, bufferPosition, request);
    if (!request.isCurrent()) return;
    if (!target && bufferPosition.column > 0)
      target = await this.targetAtPosition(editor, bufferPosition.translate([0, -1]), request);
    if (target && request.isCurrent()) await this.openTarget(target, request);
  },

  captureRequest(editor, owner = this.requestOwner, context) {
    const presentation = this.capturePresentation(editor, context);
    const sourceCurrent = SourceRequest.capture(editor, presentation);
    const mode = editor.getBuffer().getLanguageMode();
    const epoch = mode.getSyntaxRequestEpoch?.();
    return {
      editor,
      presentation,
      signal: owner?.signal,
      isCurrent: () =>
        owner &&
        !owner.signal.aborted &&
        this.requestOwner === owner &&
        sourceCurrent() &&
        editor.getGrammar() !== lumine.grammars.nullGrammar &&
        mode.getSyntaxRequestEpoch?.() === epoch,
    };
  },

  capturePresentation(editor, context) {
    const workspace = lumine.workspace;
    let item = editor;
    let pane = workspace.paneForItem(editor);
    if (!pane) {
      const element = editor.getElement?.();
      const containingPane = element?.closest?.("lumine-pane")?.getModel?.();
      if (!containingPane) return null;
      if (context && containingPane !== context.pane) return null;
      item = context?.item ?? containingPane.getActiveItem();
      pane = containingPane;
    }
    const container = pane.getContainer();
    const window = container?.getWindow();
    if (!item || !window) return null;
    const destination =
      container.getLocation() === "center" ? pane : window.getEditorContainer().getActivePane();
    return destination ? { item, pane, window, destination } : null;
  },

  async targetAtPosition(editor, bufferPosition, { signal } = {}) {
    if (signal?.aborted || editor.getGrammar() === lumine.grammars.nullGrammar) return;
    let target;
    try {
      const analysis = editor.analyzeSyntax(
        require.resolve("./syntax-analysis"),
        "target",
        { position: bufferPosition },
        { signal },
      );
      target = await waitWithSignal(analysis, signal, () => null);
    } catch (error) {
      if (signal?.aborted || error.name === "AbortError" || error.code === "ERR_STALE_SEARCH")
        return;
      throw error;
    }
    if (
      !target ||
      typeof target.destination !== "string" ||
      target.destination.length > MAX_DESTINATION
    )
      return;
    const range = Range.fromObject(target.range);
    const source = stripAngles(target.destination);
    const destination =
      target.destinationSyntax === "markdown"
        ? decodeDestination(source)
        : target.destinationSyntax === "latex"
          ? source.replace(/\\([%&#_$~])/g, "$1")
          : target.destinationSyntax === "html"
            ? decodeAttribute(source)
            : target.destinationSyntax === "xml"
              ? decodeXml(source)
              : source;
    const url = externalUrl(destination);
    if (url) return { range, url };
    if (target.markdown) {
      const filePath = filePathForLink(destination, editor.getPath());
      if (filePath) return { range, filePath };
    }
  },

  async openTarget(target, { editor, presentation, signal, isCurrent = () => true } = {}) {
    if (!isCurrent()) return;
    if (target.url) return this.openUrl(target.url);
    if (!presentation) return;
    const { item, pane, window, destination } = presentation;
    const controller = new AbortController();
    const openSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const current = () =>
      !openSignal.aborted &&
      isCurrent() &&
      !destination.isDestroyed() &&
      destination.getContainer()?.getWindow() === window;
    if (!current()) return;

    const subscriptions = new CompositeDisposable();
    const dispose = () => subscriptions.dispose();
    const abort = () => controller.abort();
    openSignal.addEventListener("abort", dispose, { once: true });
    subscriptions.add(
      new Disposable(() => openSignal.removeEventListener("abort", dispose)),
      editor.onDidDestroy(abort),
      editor.onDidChangeGrammar(abort),
      editor.onDidChangePath(abort),
      editor.getBuffer().onDidChangeText(abort),
      pane.onDidRemoveItem(({ item: removed }) => {
        if (removed === item) abort();
      }),
      pane.onDidChangeWindow(abort),
      pane.onWillDestroy(abort),
      window.onWillDestroy(abort),
      destination.onDidAddItem(({ item: opened }) => {
        const uri = opened.getURI?.() ?? opened.getUri?.() ?? opened.getPath?.();
        if (typeof uri === "string" && path.relative(uri, target.filePath) === "") {
          // A successful open can replace the pending source tab itself.
          dispose();
        }
      }),
    );
    if (destination !== pane)
      subscriptions.add(destination.onWillDestroy(abort), destination.onDidChangeWindow(abort));
    try {
      if (!(await stat(target.filePath)).isFile()) {
        throw new Error("The link target is not a file.");
      }
      if (!current()) return;
      await lumine.workspace.open(target.filePath, { pane: destination, signal: openSignal });
    } catch (error) {
      if (current()) this.reportOpenError(error);
    } finally {
      dispose();
    }
  },

  async urlForLink(editor, link) {
    if (typeof link !== "string" || link.length > MAX_DESTINATION) return;
    if (editor.getGrammar().scopeName === "source.gfm") {
      link = (await this.linkForName(editor, link)) ?? link;
    }

    return externalUrl(link);
  },

  async openUrl(url) {
    if (typeof url !== "string" || url.length > MAX_DESTINATION) return;
    try {
      await lumine.shell.openExternal(url);
    } catch (error) {
      this.reportOpenError(error);
    }
  },

  reportOpenError(error) {
    lumine.notifications.addWarning("Unable to open the link.", {
      detail: error.message,
      dismissable: true,
    });
  },

  // Get the link for the given name.
  //
  // This is for Markdown links of the style:
  //
  // ```
  // [label][name]
  //
  // [name]: https://github.com
  // ```
  //
  // Returns a {String} link
  async linkForName(editor, linkName) {
    if (typeof linkName !== "string" || linkName.length > MAX_LABEL) return;
    let value;
    try {
      value = await editor.analyzeSyntax(
        require.resolve("./syntax-analysis"),
        "reference",
        {
          name: linkName,
        },
        { signal: this.requestOwner?.signal },
      );
    } catch (error) {
      if (error.name === "AbortError" || error.code === "ERR_STALE_SEARCH") return;
      throw error;
    }
    return typeof value !== "string" || value.length > MAX_DESTINATION
      ? undefined
      : decodeDestination(stripAngles(value));
  },
};

function externalUrl(destination) {
  if (typeof destination !== "string" || destination.length > MAX_DESTINATION) return;
  try {
    const url = new URL(destination);
    if (["http:", "https:", "mailto:"].includes(url.protocol) && url.href.length <= MAX_DESTINATION)
      return url.href;
  } catch {
    // Relative Markdown destinations are resolved separately.
  }
}

function stripAngles(destination) {
  return destination.startsWith("<") ? destination.slice(1, -1) : destination;
}

const ESCAPE_OR_ENTITY = /\\([!-/:-@[-`{-~])|&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g;

function decodeDestination(destination) {
  return destination.replace(ESCAPE_OR_ENTITY, (match, escaped) => {
    if (escaped) return escaped;
    const element = document.createElement("textarea");
    element.innerHTML = match;
    const decoded = element.value;
    // A legacy prefix of an unknown name leaves its suffix and semicolon.
    // A fully decoded reference ends in a semicolon only for &semi; / &#59;.
    return decoded.length > 1 && decoded.endsWith(";") ? match : decoded;
  });
}

function decodeAttribute(destination) {
  // Parse references in attribute context, where a missing semicolon followed
  // by '=' has different rules from a text node. Quoting keeps this inert.
  const element = document.createElement("template");
  element.innerHTML = `<a data-link="${destination.replace(/"/g, "&quot;")}"></a>`;
  return element.content.firstChild.getAttribute("data-link");
}

function decodeXml(destination) {
  const predefined = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
  return destination.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|apos|quot);/g, (match, name) => {
    if (!name.startsWith("#")) return predefined[name];
    const value = name.startsWith("#x") ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff)
      ? String.fromCodePoint(value)
      : match;
  });
}

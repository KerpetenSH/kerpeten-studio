import { CString, FFIType, JSCallback, ptr } from "bun:ffi";
import { existsSync } from "node:fs";
import { loadGtkBindings } from "./gtk-symbols.ts";
import { type WindowHost, type WindowOptions, WindowUnsupportedError } from "./WindowHost.ts";

const PINNED_BUFFERS: Buffer[] = [];

const PINNED_CALLBACKS: JSCallback[] = [];

function cstr(text: string) {
  const buf = Buffer.from(`${text}\0`, "utf8");

  PINNED_BUFFERS.push(buf);

  return ptr(buf);
}

function emitEvent(event: string, extra?: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ event, ...extra })}\n`);
}

export class GtkWindowHost implements WindowHost {
  public open(options: WindowOptions): never {
    if (process.platform !== "linux") {
      throw new WindowUnsupportedError("GtkWindowHost is only supported on Linux");
    }

    let bindings: ReturnType<typeof loadGtkBindings>;

    try {
      bindings = loadGtkBindings();
    } catch (error) {
      throw new WindowUnsupportedError(
        `Failed to load GTK3/WebKit2GTK shared libraries: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const { libc, glib, gobject, gtk, webkit } = bindings;

    libc.symbols.prctl(1, 15n, 0n, 0n, 0n);
    glib.symbols.g_set_prgname(cstr("kerpeten-studio"));

    const initOk = gtk.symbols.gtk_init_check(null, null);

    if (initOk === 0) {
      emitEvent("no_display");
      process.exit(3);
    }

    const windowPtr = options.offscreen === true ? gtk.symbols.gtk_offscreen_window_new() : gtk.symbols.gtk_window_new(0);

    gtk.symbols.gtk_window_set_title(windowPtr, cstr(options.title));
    gtk.symbols.gtk_window_set_default_size(windowPtr, options.width, options.height);

    if (options.iconPath !== null && existsSync(options.iconPath)) {
      gtk.symbols.gtk_window_set_icon_from_file(windowPtr, cstr(options.iconPath), null);
    }

    const contextPtr = webkit.symbols.webkit_web_context_new_ephemeral();
    const viewPtr = webkit.symbols.webkit_web_view_new_with_context(contextPtr);

    if (options.offscreen === true) {
      gtk.symbols.gtk_widget_set_size_request(viewPtr, options.width, options.height);
    }

    const settingsPtr = webkit.symbols.webkit_web_view_get_settings(viewPtr);

    webkit.symbols.webkit_settings_set_enable_developer_extras(settingsPtr, options.developerExtras === true ? 1 : 0);
    gtk.symbols.gtk_container_add(windowPtr, viewPtr);

    const onDestroy = new JSCallback(
      () => {
        emitEvent("closed");
        gtk.symbols.gtk_main_quit();
      },
      { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    );

    const onLoadChanged = new JSCallback(
      (_webView, loadEvent) => {
        if (loadEvent === 3) {
          emitEvent("loaded");
        }
      },
      { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.void },
    );

    const onDecidePolicy = new JSCallback(
      (_webView, decisionPtr, decisionType) => {
        if (decisionType === 0 || decisionType === 1) {
          const actionPtr = webkit.symbols.webkit_navigation_policy_decision_get_navigation_action(decisionPtr);
          const reqPtr = webkit.symbols.webkit_navigation_action_get_request(actionPtr);
          const uriPtr = webkit.symbols.webkit_uri_request_get_uri(reqPtr);

          if (uriPtr !== null) {
            const uri = new CString(uriPtr).toString();
            const allowed = uri.startsWith(options.origin) || uri === "about:blank";

            if (!allowed) {
              webkit.symbols.webkit_policy_decision_ignore(decisionPtr);

              return 1;
            }
          }
        }

        webkit.symbols.webkit_policy_decision_use(decisionPtr);

        return 1;
      },
      { args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    );

    const onTerminated = new JSCallback(
      () => {
        emitEvent("crashed");
        process.exit(4);
      },
      { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.void },
    );

    PINNED_CALLBACKS.push(onDestroy, onLoadChanged, onDecidePolicy, onTerminated);

    gobject.symbols.g_signal_connect_data(windowPtr, cstr("destroy"), onDestroy.ptr, null, null, 0);
    gobject.symbols.g_signal_connect_data(viewPtr, cstr("load-changed"), onLoadChanged.ptr, null, null, 0);
    gobject.symbols.g_signal_connect_data(viewPtr, cstr("decide-policy"), onDecidePolicy.ptr, null, null, 0);
    gobject.symbols.g_signal_connect_data(viewPtr, cstr("web-process-terminated"), onTerminated.ptr, null, null, 0);

    webkit.symbols.webkit_web_view_load_uri(viewPtr, cstr(options.url));
    if (!options.offscreen && process.env.KERPETEN_STUDIO_MAXIMIZED === "1") gtk.symbols.gtk_window_maximize(windowPtr);
    gtk.symbols.gtk_widget_show_all(windowPtr);
    emitEvent("ready");
    gtk.symbols.gtk_main();
    process.exit(0);
  }
}

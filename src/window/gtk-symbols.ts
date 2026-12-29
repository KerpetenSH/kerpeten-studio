import { dlopen, FFIType } from "bun:ffi";

export function loadGtkBindings() {
  const libc = dlopen("libc.so.6", {
    prctl: {
      args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64],
      returns: FFIType.i32,
    },
  });

  const glib = dlopen("libglib-2.0.so.0", {
    g_set_prgname: { args: [FFIType.ptr], returns: FFIType.void },
    g_timeout_add: { args: [FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
  });

  const gobject = dlopen("libgobject-2.0.so.0", {
    g_signal_connect_data: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32],
      returns: FFIType.u64,
    },
  });

  const gtk = dlopen("libgtk-3.so.0", {
    gtk_init_check: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    gtk_window_new: { args: [FFIType.i32], returns: FFIType.ptr },
    gtk_offscreen_window_new: { args: [], returns: FFIType.ptr },
    gtk_window_set_title: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    gtk_window_maximize: { args: [FFIType.ptr], returns: FFIType.void },
    gtk_window_set_default_size: { args: [FFIType.ptr, FFIType.i32, FFIType.i32], returns: FFIType.void },
    gtk_window_set_icon_from_file: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    gtk_container_add: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    gtk_widget_set_size_request: { args: [FFIType.ptr, FFIType.i32, FFIType.i32], returns: FFIType.void },
    gtk_widget_show_all: { args: [FFIType.ptr], returns: FFIType.void },
    gtk_widget_destroy: { args: [FFIType.ptr], returns: FFIType.void },
    gtk_main: { args: [], returns: FFIType.void },
    gtk_main_quit: { args: [], returns: FFIType.void },
  });

  const webkit = dlopen("libwebkit2gtk-4.1.so.0", {
    webkit_web_context_new_ephemeral: { args: [], returns: FFIType.ptr },
    webkit_web_view_new_with_context: { args: [FFIType.ptr], returns: FFIType.ptr },
    webkit_web_view_load_uri: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    webkit_web_view_get_settings: { args: [FFIType.ptr], returns: FFIType.ptr },
    webkit_settings_set_enable_developer_extras: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.void },
    webkit_navigation_policy_decision_get_navigation_action: { args: [FFIType.ptr], returns: FFIType.ptr },
    webkit_navigation_action_get_request: { args: [FFIType.ptr], returns: FFIType.ptr },
    webkit_uri_request_get_uri: { args: [FFIType.ptr], returns: FFIType.ptr },
    webkit_policy_decision_ignore: { args: [FFIType.ptr], returns: FFIType.void },
    webkit_policy_decision_use: { args: [FFIType.ptr], returns: FFIType.void },
  });

  return { libc, glib, gobject, gtk, webkit };
}

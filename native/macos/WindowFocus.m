#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>

// The editor may cover a different app. Keep its running instance, never a
// reusable PID or a window title. No Accessibility permission is needed.
static void releaseApplication(napi_env env, void *data, void *hint) {
    CFRelease(data);
}

static napi_value restoreApplication(napi_env env, napi_callback_info info) {
    void *data = NULL;
    if (![NSThread isMainThread] || !NSApp.active ||
        napi_get_cb_info(env, info, NULL, NULL, NULL, &data) != napi_ok || !data) return NULL;
    NSRunningApplication *target = (__bridge NSRunningApplication *)data;
    if (!target.terminated && !target.hidden) {
        [NSApp yieldActivationToApplication:target];
        [target activateFromApplication:NSRunningApplication.currentApplication options:0];
    }
    return NULL;
}

static napi_value rememberApplication(napi_env env, napi_callback_info info) {
    if (![NSThread isMainThread] || !NSApp) return NULL;
    NSRunningApplication *target = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!target || [target isEqual:NSRunningApplication.currentApplication]) return NULL;
    napi_value restore;
    if (napi_create_function(env, "restoreApplication", NAPI_AUTO_LENGTH, restoreApplication,
                             (__bridge void *)target, &restore) != napi_ok) return NULL;
    void *retained = (__bridge_retained void *)target;
    if (napi_add_finalizer(env, restore, retained, releaseApplication, NULL, NULL) != napi_ok) {
        CFRelease(retained);
        return NULL;
    }
    return restore;
}

// Electron's main process supplies the NSView and NSImage handles synchronously.
static void *nativeHandle(napi_env env, napi_value value) {
    void *bytes = NULL;
    size_t size = 0;
    if (napi_get_buffer_info(env, value, &bytes, &size) != napi_ok || size != sizeof(void *)) return NULL;
    void *handle = NULL;
    memcpy(&handle, bytes, size);
    return handle;
}

// Keep the bottom controls in window coordinates while Chromium is still
// presenting frames at the previous height. Mask the web view underneath so
// translucent themes don't get a second coat of background.
static napi_value setPanelFooter(napi_env env, napi_callback_info info) {
    size_t count = 3;
    napi_value args[3], result;
    if (![NSThread isMainThread] || napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok ||
        (count != 1 && count != 3)) return NULL;
    NSView *view = (__bridge NSView *)nativeHandle(env, args[0]);
    CALayer *content = view.layer;
    CALayer *parent = content.superlayer;
    NSString *name = @"ArtemioPanelFooter";
    if (!parent || parent.geometryFlipped || content.geometryFlipped) return NULL;
    if (count == 1) {
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        if ([content.mask.name isEqual:name]) content.mask = nil;
        for (CALayer *layer in [parent.sublayers copy]) {
            if ([layer.name isEqual:name]) [layer removeFromSuperlayer];
        }
        [CATransaction commit];
        return NULL;
    }

    double height;
    if (content.mask || napi_get_value_double(env, args[2], &height) != napi_ok ||
        !(height > 0 && height < NSHeight(view.bounds))) return NULL;
    NSImage *image = (__bridge NSImage *)nativeHandle(env, args[1]);
    CGImageRef pixels = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (!pixels) return NULL;
    CALayer *footer = [CALayer layer];
    footer.name = name;
    footer.contents = (__bridge id)pixels;
    footer.frame = CGRectMake(0, 0, NSWidth(view.bounds), height);
    footer.autoresizingMask = kCALayerMaxYMargin;
    CALayer *clip = [CALayer layer];
    clip.name = name;
    clip.backgroundColor = NSColor.blackColor.CGColor;
    clip.frame = CGRectMake(0, height, NSWidth(view.bounds), NSHeight(view.bounds) - height);
    clip.autoresizingMask = kCALayerWidthSizable | kCALayerHeightSizable;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    content.mask = clip;
    [parent insertSublayer:footer above:content];
    [CATransaction commit];
    [CATransaction flush];
    napi_get_boolean(env, true, &result);
    return result;
}

NAPI_MODULE_INIT() {
    napi_value function;
    napi_create_function(env, "rememberApplication", NAPI_AUTO_LENGTH, rememberApplication, NULL, &function);
    napi_set_named_property(env, exports, "rememberApplication", function);
    napi_create_function(env, "setPanelFooter", NAPI_AUTO_LENGTH, setPanelFooter, NULL, &function);
    napi_set_named_property(env, exports, "setPanelFooter", function);
    return exports;
}

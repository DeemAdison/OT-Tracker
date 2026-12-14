#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <arpa/inet.h>
#import <unistd.h>

static const NSInteger kOTShellVersion = 2;

@interface AssetSchemeHandler : NSObject <WKURLSchemeHandler>
@property (atomic, copy) NSString *distPath;
@property (atomic, copy) NSString *bundledDistPath;
@end

@implementation AssetSchemeHandler

- (instancetype)initWithDistPath:(NSString *)path bundledPath:(NSString *)bundledPath {
    self = [super init];
    if (self) {
        _distPath = [[path stringByStandardizingPath] copy];
        _bundledDistPath = [[bundledPath stringByStandardizingPath] copy];
    }
    return self;
}

- (void)webView:(WKWebView *)webView startURLSchemeTask:(id<WKURLSchemeTask>)urlSchemeTask {
    NSURL *url = urlSchemeTask.request.URL;
    NSString *path = url.path;
    if (path.length == 0 || [path isEqualToString:@"/"]) {
        path = @"/index.html";
    }

    NSString *activeRoot = self.distPath ?: self.bundledDistPath;
    NSString *candidate = [[activeRoot stringByAppendingPathComponent:path] stringByStandardizingPath];
    if (![candidate hasPrefix:activeRoot]) {
        candidate = [activeRoot stringByAppendingPathComponent:@"index.html"];
    }

    NSString *filePath = candidate;
    BOOL isDir = NO;
    if (![[NSFileManager defaultManager] fileExistsAtPath:filePath isDirectory:&isDir] || isDir) {
        NSString *reqExt = [path pathExtension].lowercaseString;
        BOOL isStaticAsset = (reqExt.length > 0 && ![reqExt isEqualToString:@"html"])
            || [path hasPrefix:@"/assets/"]
            || [path hasPrefix:@"/ota/"]
            || [path hasPrefix:@"/templates/"];
        if (isStaticAsset) {
            NSHTTPURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:url statusCode:404 HTTPVersion:@"HTTP/1.1" headerFields:@{@"Cache-Control": @"no-store"}];
            [urlSchemeTask didReceiveResponse:response];
            [urlSchemeTask didFinish];
            return;
        }
        // Fallback for SPA routing only
        filePath = [activeRoot stringByAppendingPathComponent:@"index.html"];
        if (![[NSFileManager defaultManager] fileExistsAtPath:filePath] && self.bundledDistPath) {
            filePath = [self.bundledDistPath stringByAppendingPathComponent:@"index.html"];
        }
    }

    NSData *data = [NSData dataWithContentsOfFile:filePath];
    if (data) {
        NSString *ext = [filePath pathExtension].lowercaseString;
        NSString *mimeType = @"application/octet-stream";
        if ([ext isEqualToString:@"html"]) mimeType = @"text/html; charset=utf-8";
        else if ([ext isEqualToString:@"js"] || [ext isEqualToString:@"mjs"]) mimeType = @"application/javascript; charset=utf-8";
        else if ([ext isEqualToString:@"css"]) mimeType = @"text/css; charset=utf-8";
        else if ([ext isEqualToString:@"json"]) mimeType = @"application/json";
        else if ([ext isEqualToString:@"png"]) mimeType = @"image/png";
        else if ([ext isEqualToString:@"jpg"] || [ext isEqualToString:@"jpeg"]) mimeType = @"image/jpeg";
        else if ([ext isEqualToString:@"svg"]) mimeType = @"image/svg+xml";
        else if ([ext isEqualToString:@"ico"]) mimeType = @"image/x-icon";
        else if ([ext isEqualToString:@"woff2"]) mimeType = @"font/woff2";
        else if ([ext isEqualToString:@"woff"]) mimeType = @"font/woff";
        else if ([ext isEqualToString:@"ttf"]) mimeType = @"font/ttf";
        else if ([ext isEqualToString:@"wasm"]) mimeType = @"application/wasm";
        else if ([ext isEqualToString:@"pdf"]) mimeType = @"application/pdf";

        NSDictionary *headers = @{
            @"Content-Type": mimeType,
            @"Access-Control-Allow-Origin": @"*",
            @"Cache-Control": @"no-cache"
        };
        NSHTTPURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:url statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:headers];
        [urlSchemeTask didReceiveResponse:response];
        [urlSchemeTask didReceiveData:data];
        [urlSchemeTask didFinish];
    } else {
        NSHTTPURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:url statusCode:404 HTTPVersion:@"HTTP/1.1" headerFields:nil];
        [urlSchemeTask didReceiveResponse:response];
        [urlSchemeTask didFinish];
    }
}

- (void)webView:(WKWebView *)webView stopURLSchemeTask:(id<WKURLSchemeTask>)urlSchemeTask {
}

@end

@interface AppDelegate : NSObject <NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) WKWebView *hiddenPrintWebView;
@property (nonatomic, strong) AssetSchemeHandler *schemeHandler;
@property (nonatomic, copy) NSString *bundledDistPath;
@property (nonatomic, assign) int serverSocket;
@property (nonatomic, assign) BOOL isListeningAuth;
@property (nonatomic, assign) BOOL otaUpdating;
@end

@implementation AppDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    // 1. Setup Main Menu
    [self setupMenu];

    // 2. Setup Window
    NSRect screenRect = [[NSScreen mainScreen] visibleFrame];
    CGFloat width = MIN(1260, screenRect.size.width * 0.92);
    CGFloat height = MIN(860, screenRect.size.height * 0.92);
    NSRect frame = NSMakeRect((screenRect.size.width - width) / 2 + screenRect.origin.x,
                              (screenRect.size.height - height) / 2 + screenRect.origin.y,
                              width, height);

    NSWindowStyleMask style = NSWindowStyleMaskTitled |
                              NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable |
                              NSWindowStyleMaskResizable;

    self.window = [[NSWindow alloc] initWithContentRect:frame
                                              styleMask:style
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];

    self.window.title = @"ระบบบันทึกและคำนวณเงิน OT (Personal OT Tracker)";
    self.window.minSize = NSMakeSize(960, 640);
    self.window.delegate = self;
    [self.window center];

    // 3. Locate bundled dist folder + resolve active OTA overlay (with auto-rollback safety)
    NSString *bundleResPath = [[NSBundle mainBundle] resourcePath];
    NSString *distPath = [bundleResPath stringByAppendingPathComponent:@"dist"];

    if (![[NSFileManager defaultManager] fileExistsAtPath:distPath]) {
        NSString *currentDir = [[NSFileManager defaultManager] currentDirectoryPath];
        distPath = [currentDir stringByAppendingPathComponent:@"dist"];
    }
    self.bundledDistPath = distPath;

    NSString *activeDist = [self resolveInitialDistPath:distPath];
    BOOL usingOta = ![activeDist isEqualToString:distPath];

    // 4. Setup WKWebView Configuration
    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = [WKWebsiteDataStore defaultDataStore];

    self.schemeHandler = [[AssetSchemeHandler alloc] initWithDistPath:activeDist bundledPath:distPath];
    [config setURLSchemeHandler:self.schemeHandler forURLScheme:@"app"];

    WKUserContentController *userContent = [[WKUserContentController alloc] init];
    [userContent addScriptMessageHandler:self name:@"nativeSaveFile"];
    [userContent addScriptMessageHandler:self name:@"nativePrint"];
    [userContent addScriptMessageHandler:self name:@"nativeSavePDF"];
    [userContent addScriptMessageHandler:self name:@"nativeSaveDatabase"];
    [userContent addScriptMessageHandler:self name:@"nativeLoadDatabase"];
    [userContent addScriptMessageHandler:self name:@"nativeGoogleAuth"];
    [userContent addScriptMessageHandler:self name:@"nativeApplyOtaUpdate"];
    [userContent addScriptMessageHandler:self name:@"nativeOtaHealthy"];

    NSString *shellInitJs = [NSString stringWithFormat:@"window.__OT_SHELL_INFO__ = { platform: 'macos', shellVersion: %ld, activeSource: '%@' };",
                             (long)kOTShellVersion, usingOta ? @"ota" : @"bundled"];
    WKUserScript *shellScript = [[WKUserScript alloc] initWithSource:shellInitJs
                                                       injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                                    forMainFrameOnly:YES];
    [userContent addUserScript:shellScript];
    config.userContentController = userContent;

    config.applicationNameForUserAgent = @"Version/17.5 Safari/605.1.15";

    // 5. Create WKWebView
    self.webView = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:config];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.UIDelegate = self;
    self.webView.navigationDelegate = self;

    [self.window.contentView addSubview:self.webView];

    NSURL *appURL = [NSURL URLWithString:@"app://localhost/index.html"];
    [self.webView loadRequest:[NSURLRequest requestWithURL:appURL]];

    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (NSString *)appSupportDirPath {
    NSArray *paths = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES);
    NSString *appSupportDir = [paths firstObject];
    NSString *otDir = [appSupportDir stringByAppendingPathComponent:@"OT_Tracker"];
    BOOL isDir = NO;
    if (![[NSFileManager defaultManager] fileExistsAtPath:otDir isDirectory:&isDir]) {
        [[NSFileManager defaultManager] createDirectoryAtPath:otDir withIntermediateDirectories:YES attributes:nil error:nil];
    }
    return otDir;
}

- (NSString *)otaDistDirPath {
    return [[self appSupportDirPath] stringByAppendingPathComponent:@"web-dist"];
}

- (NSString *)otaPrevDirPath {
    return [[self appSupportDirPath] stringByAppendingPathComponent:@"web-dist-prev"];
}

- (NSString *)otaPendingMarkerPath {
    return [[self appSupportDirPath] stringByAppendingPathComponent:@"ota_pending.txt"];
}

- (NSString *)resolveInitialDistPath:(NSString *)bundledPath {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *otaDir = [self otaDistDirPath];
    NSString *prevDir = [self otaPrevDirPath];
    NSString *marker = [self otaPendingMarkerPath];

    // Auto-rollback if a newly applied OTA crashed or failed to report healthy on previous launch
    if ([fm fileExistsAtPath:marker]) {
        NSString *countStr = [NSString stringWithContentsOfFile:marker encoding:NSUTF8StringEncoding error:nil];
        NSInteger attempts = [countStr integerValue];
        if (attempts >= 1) {
            [fm removeItemAtPath:otaDir error:nil];
            if ([fm fileExistsAtPath:[prevDir stringByAppendingPathComponent:@"index.html"]]) {
                [fm moveItemAtPath:prevDir toPath:otaDir error:nil];
            }
            [fm removeItemAtPath:marker error:nil];
        } else {
            [@"1" writeToFile:marker atomically:YES encoding:NSUTF8StringEncoding error:nil];
        }
    }

    if ([fm fileExistsAtPath:[otaDir stringByAppendingPathComponent:@"index.html"]]) {
        return otaDir;
    }
    return bundledPath;
}

- (NSString *)sha256HexForData:(NSData *)data {
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, hash);
    NSMutableString *hex = [NSMutableString stringWithCapacity:CC_SHA256_DIGEST_LENGTH * 2];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) {
        [hex appendFormat:@"%02x", hash[i]];
    }
    return hex;
}

- (void)applyOtaUpdateWithDict:(NSDictionary *)dict {
    if (self.otaUpdating) return;
    NSString *bundleUrl = [dict[@"bundleUrl"] isKindOfClass:[NSString class]] ? dict[@"bundleUrl"] : @"";
    NSString *expectedSha = [dict[@"sha256"] isKindOfClass:[NSString class]] ? dict[@"sha256"] : @"";
    NSString *webVer = [dict[@"webVersion"] isKindOfClass:[NSString class]] ? dict[@"webVersion"] : @"";

    if (![bundleUrl hasPrefix:@"https://deemadison.github.io/OT-Tracker/"]) {
        [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": @"URL อัปเดตไม่ได้รับอนุญาต" }];
        return;
    }

    self.otaUpdating = YES;
    [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"downloading", @"message": @"กำลังดาวน์โหลดแพ็กเกจอัปเดต..." }];

    NSURL *url = [NSURL URLWithString:bundleUrl];
    NSURLRequest *req = [NSURLRequest requestWithURL:url cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:45.0];

    NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData * _Nullable data, NSURLResponse * _Nullable response, NSError * _Nullable error) {
        if (error || !data || data.length < 100) {
            dispatch_async(dispatch_get_main_queue(), ^{
                self.otaUpdating = NO;
                [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": error.localizedDescription ?: @"ดาวน์โหลดไฟล์อัปเดตไม่สำเร็จ" }];
            });
            return;
        }

        NSHTTPURLResponse *httpResp = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
        if (httpResp && (httpResp.statusCode < 200 || httpResp.statusCode >= 300)) {
            dispatch_async(dispatch_get_main_queue(), ^{
                self.otaUpdating = NO;
                [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": [NSString stringWithFormat:@"เซิร์ฟเวอร์ตอบกลับ HTTP %ld", (long)httpResp.statusCode] }];
            });
            return;
        }

        dispatch_async(dispatch_get_main_queue(), ^{
            [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"verifying", @"message": @"กำลังตรวจสอบความถูกต้องไฟล์ (SHA-256)..." }];
        });

        NSString *actualSha = [self sha256HexForData:data];
        if (expectedSha.length > 0 && ![actualSha.lowercaseString isEqualToString:expectedSha.lowercaseString]) {
            dispatch_async(dispatch_get_main_queue(), ^{
                self.otaUpdating = NO;
                [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": @"ตรวจสอบ SHA-256 ไม่ผ่าน กรุณาลองใหม่อีกครั้ง" }];
            });
            return;
        }

        dispatch_async(dispatch_get_main_queue(), ^{
            [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"extracting", @"message": @"กำลังแตกไฟล์และสลับเวอร์ชัน..." }];
        });

        NSFileManager *fm = [NSFileManager defaultManager];
        NSString *baseDir = [self appSupportDirPath];
        NSString *zipPath = [baseDir stringByAppendingPathComponent:@"ota-download.zip"];
        NSString *stageDir = [baseDir stringByAppendingPathComponent:@"web-dist-stage"];
        NSString *otaDir = [self otaDistDirPath];
        NSString *prevDir = [self otaPrevDirPath];

        [fm removeItemAtPath:zipPath error:nil];
        [fm removeItemAtPath:stageDir error:nil];
        [fm createDirectoryAtPath:stageDir withIntermediateDirectories:YES attributes:nil error:nil];

        NSError *writeErr = nil;
        if (![data writeToFile:zipPath options:NSDataWritingAtomic error:&writeErr]) {
            dispatch_async(dispatch_get_main_queue(), ^{
                self.otaUpdating = NO;
                [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": @"เขียนไฟล์อัปเดตไม่สำเร็จ" }];
            });
            return;
        }

        NSTask *unzip = [[NSTask alloc] init];
        unzip.executableURL = [NSURL fileURLWithPath:@"/usr/bin/ditto"];
        unzip.arguments = @[@"-xk", zipPath, stageDir];
        NSError *taskErr = nil;
        [unzip launchAndReturnError:&taskErr];
        [unzip waitUntilExit];
        [fm removeItemAtPath:zipPath error:nil];

        if (taskErr || unzip.terminationStatus != 0 || ![fm fileExistsAtPath:[stageDir stringByAppendingPathComponent:@"index.html"]]) {
            [fm removeItemAtPath:stageDir error:nil];
            dispatch_async(dispatch_get_main_queue(), ^{
                self.otaUpdating = NO;
                [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": @"แตกไฟล์อัปเดตไม่สำเร็จ (ไม่พบ index.html)" }];
            });
            return;
        }

        // Atomic swap with previous version preserved for auto-rollback
        [fm removeItemAtPath:prevDir error:nil];
        if ([fm fileExistsAtPath:otaDir]) {
            [fm moveItemAtPath:otaDir toPath:prevDir error:nil];
        }
        NSError *moveErr = nil;
        if (![fm moveItemAtPath:stageDir toPath:otaDir error:&moveErr]) {
            if ([fm fileExistsAtPath:prevDir]) [fm moveItemAtPath:prevDir toPath:otaDir error:nil];
            [fm removeItemAtPath:stageDir error:nil];
            dispatch_async(dispatch_get_main_queue(), ^{
                self.otaUpdating = NO;
                [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{ @"status": @"error", @"error": @"สลับโฟลเดอร์เวอร์ชันใหม่ไม่สำเร็จ" }];
            });
            return;
        }

        [@"0" writeToFile:[self otaPendingMarkerPath] atomically:YES encoding:NSUTF8StringEncoding error:nil];

        dispatch_async(dispatch_get_main_queue(), ^{
            self.otaUpdating = NO;
            self.schemeHandler.distPath = otaDir;
            [self sendJsonCallback:@"__onNativeOtaStatus" payload:@{
                @"status": @"reloading",
                @"message": [NSString stringWithFormat:@"อัปเดตเป็น v%@ เรียบร้อย! กำลังรีโหลด...", webVer]
            }];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(450 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
                NSURL *appURL = [NSURL URLWithString:@"app://localhost/index.html"];
                [self.webView loadRequest:[NSURLRequest requestWithURL:appURL]];
            });
        });
    }];
    [task resume];
}

- (NSString *)databaseFilePath {
    return [[self appSupportDirPath] stringByAppendingPathComponent:@"ot_database.json"];
}

- (void)injectDatabaseToWebView:(WKWebView *)webView {
    NSString *dbPath = [self databaseFilePath];
    if ([[NSFileManager defaultManager] fileExistsAtPath:dbPath]) {
        NSString *jsonString = [NSString stringWithContentsOfFile:dbPath encoding:NSUTF8StringEncoding error:nil];
        if (jsonString && jsonString.length > 0) {
            NSData *jsonData = [jsonString dataUsingEncoding:NSUTF8StringEncoding];
            NSString *base64 = [jsonData base64EncodedStringWithOptions:0];
            NSString *js = [NSString stringWithFormat:@"try { const bin = atob('%@'); const bytes = Uint8Array.from(bin, c => c.charCodeAt(0)); const decoded = new TextDecoder('utf-8').decode(bytes); window.__INITIAL_NATIVE_DB__ = decoded; if (window.__onNativeDatabaseLoaded) window.__onNativeDatabaseLoaded(decoded); } catch(e) { console.error(e); }", base64];
            [webView evaluateJavaScript:js completionHandler:nil];
        }
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    [self injectDatabaseToWebView:webView];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return YES;
}

- (void)windowWillClose:(NSNotification *)notification {
    [self stopLocalOAuthServer];
    if (self.webView) {
        [self.webView evaluateJavaScript:@"if (window.__syncDatabaseToNative) window.__syncDatabaseToNative();" completionHandler:nil];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    }
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    [self stopLocalOAuthServer];
    if (self.webView) {
        [self.webView evaluateJavaScript:@"if (window.__syncDatabaseToNative) window.__syncDatabaseToNative();" completionHandler:nil];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    }
    return NSTerminateNow;
}

// WKUIDelegate: Handle <input type="file"> dialog
- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> * _Nullable URLs))completionHandler {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    panel.canChooseDirectories = parameters.allowsDirectories;
    panel.canChooseFiles = YES;
    panel.title = @"เลือกไฟล์ (PDF หรือ JSON)";
    panel.allowedFileTypes = nil;

    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        if (result == NSModalResponseOK) {
            completionHandler(panel.URLs);
        } else {
            completionHandler(nil);
        }
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = message;
    [alert addButtonWithTitle:@"ตกลง"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse returnCode) {
        completionHandler();
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL result))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"ยืนยันการดำเนินการ";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"ตกลง"];
    [alert addButtonWithTitle:@"ยกเลิก"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse returnCode) {
        completionHandler(returnCode == NSAlertFirstButtonReturn);
    }];
}

- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)navigationAction windowFeatures:(WKWindowFeatures *)windowFeatures {
    NSURL *targetURL = navigationAction.request.URL;
    if (targetURL && targetURL.absoluteString.length > 0) {
        [[NSWorkspace sharedWorkspace] openURL:targetURL];
    }
    return nil;
}

- (void)sendJsonCallback:(NSString *)callbackName payload:(NSDictionary *)resDict {
    NSData *jsonBytes = [NSJSONSerialization dataWithJSONObject:resDict options:0 error:nil];
    if (!jsonBytes) return;
    NSString *jsonStr = [[NSString alloc] initWithData:jsonBytes encoding:NSUTF8StringEncoding];
    NSString *cb = [NSString stringWithFormat:@"if (window.%@) { window.%@(%@); }", callbackName, callbackName, jsonStr];
    [self.webView evaluateJavaScript:cb completionHandler:nil];
}

// WKScriptMessageHandler
- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    if ([message.name isEqualToString:@"nativeSaveFile"]) {
        NSDictionary *dict = (NSDictionary *)message.body;
        NSString *suggestedFilename = dict[@"filename"] ?: @"OT_Document.xlsx";
        NSString *base64Str = dict[@"base64"] ?: @"";

        dispatch_async(dispatch_get_main_queue(), ^{
            [NSApp activateIgnoringOtherApps:YES];
            [self.window makeKeyAndOrderFront:nil];

            NSData *data = [[NSData alloc] initWithBase64EncodedString:base64Str options:NSDataBase64DecodingIgnoreUnknownCharacters];
            if (!data) {
                [self sendJsonCallback:@"__macSaveCallback" payload:@{ @"error": @"Invalid Base64" }];
                return;
            }

            NSSavePanel *savePanel = [NSSavePanel savePanel];
            savePanel.nameFieldStringValue = suggestedFilename;
            savePanel.title = @"เลือกโฟลเดอร์สำหรับบันทึกเอกสาร";
            savePanel.prompt = @"บันทึกไฟล์";

            NSModalResponse result = [savePanel runModal];
            NSDictionary *resDict = nil;
            if (result == NSModalResponseOK && savePanel.URL) {
                NSError *writeErr = nil;
                BOOL success = [data writeToURL:savePanel.URL options:NSDataWritingAtomic error:&writeErr];
                if (success) {
                    resDict = @{
                        @"success": @YES,
                        @"path": savePanel.URL.path ?: @"",
                        @"filename": savePanel.URL.lastPathComponent ?: suggestedFilename
                    };
                } else {
                    resDict = @{ @"error": writeErr.localizedDescription ?: @"Write failed" };
                }
            } else {
                resDict = @{ @"cancelled": @YES };
            }

            [self sendJsonCallback:@"__macSaveCallback" payload:resDict];
        });
    } else if ([message.name isEqualToString:@"nativePrint"]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [NSApp activateIgnoringOtherApps:YES];
            [self.window makeKeyAndOrderFront:nil];

            NSDictionary *dict = [message.body isKindOfClass:[NSDictionary class]] ? (NSDictionary *)message.body : nil;
            NSString *orientation = dict[@"orientation"] ?: @"landscape";
            NSString *html = dict[@"html"];

            NSPrintInfo *printInfo = [[NSPrintInfo alloc] initWithDictionary:[[NSPrintInfo sharedPrintInfo] dictionary]];
            if ([orientation isEqualToString:@"portrait"]) {
                [printInfo setOrientation:NSPaperOrientationPortrait];
            } else {
                [printInfo setOrientation:NSPaperOrientationLandscape];
            }
            [printInfo setTopMargin:15];
            [printInfo setBottomMargin:15];
            [printInfo setLeftMargin:15];
            [printInfo setRightMargin:15];
            [printInfo setHorizontalPagination:NSPrintingPaginationModeFit];
            [printInfo setVerticalPagination:NSPrintingPaginationModeAutomatic];

            if (html && html.length > 0) {
                CGFloat w = [orientation isEqualToString:@"portrait"] ? 794.0 : 1123.0;
                CGFloat h = [orientation isEqualToString:@"portrait"] ? 1123.0 : 794.0;
                WKWebViewConfiguration *pConfig = [[WKWebViewConfiguration alloc] init];
                pConfig.websiteDataStore = [WKWebsiteDataStore defaultDataStore];

                if (self.hiddenPrintWebView) {
                    [self.hiddenPrintWebView removeFromSuperview];
                    self.hiddenPrintWebView = nil;
                }

                // Add offscreen into window hierarchy so WebKit renders reliably before printing
                self.hiddenPrintWebView = [[WKWebView alloc] initWithFrame:CGRectMake(-3000, -3000, w, h) configuration:pConfig];
                [self.window.contentView addSubview:self.hiddenPrintWebView];
                [self.hiddenPrintWebView loadHTMLString:html baseURL:[NSURL URLWithString:@"app://localhost/"]];

                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(450 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
                    NSPrintOperation *op = [self.hiddenPrintWebView printOperationWithPrintInfo:printInfo];
                    op.showsPrintPanel = YES;
                    [op runOperationModalForWindow:self.window delegate:nil didRunSelector:nil contextInfo:nil];
                });
            } else {
                NSPrintOperation *op = [self.webView printOperationWithPrintInfo:printInfo];
                op.showsPrintPanel = YES;
                [op runOperationModalForWindow:self.window delegate:nil didRunSelector:nil contextInfo:nil];
            }
        });
    } else if ([message.name isEqualToString:@"nativeSavePDF"]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            NSDictionary *dict = [message.body isKindOfClass:[NSDictionary class]] ? (NSDictionary *)message.body : nil;
            NSString *suggestedFilename = dict[@"filename"] ?: @"OT_Document.pdf";
            NSString *orientation = dict[@"orientation"] ?: @"landscape";
            NSString *html = dict[@"html"];

            if (@available(macOS 11.0, *)) {
                NSSavePanel *savePanel = [NSSavePanel savePanel];
                savePanel.nameFieldStringValue = suggestedFilename;
                savePanel.title = @"บันทึกเอกสารเป็นไฟล์ PDF";
                savePanel.prompt = @"บันทึก";
                savePanel.allowedFileTypes = @[@"pdf"];

                NSModalResponse res = [savePanel runModal];
                if (res == NSModalResponseOK && savePanel.URL) {
                    NSURL *destURL = savePanel.URL;
                    CGFloat w = [orientation isEqualToString:@"portrait"] ? 794.0 : 1123.0;
                    CGFloat h = [orientation isEqualToString:@"portrait"] ? 1123.0 : 794.0;

                    WKWebViewConfiguration *pConfig = [[WKWebViewConfiguration alloc] init];
                    WKWebView *pdfView = [[WKWebView alloc] initWithFrame:CGRectMake(0, 0, w, h) configuration:pConfig];

                    if (html && html.length > 0) {
                        [pdfView loadHTMLString:html baseURL:[NSURL URLWithString:@"app://localhost/"]];
                    } else {
                        pdfView = self.webView;
                    }

                    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(400 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
                        WKPDFConfiguration *pdfConfig = [[WKPDFConfiguration alloc] init];
                        [pdfView createPDFWithConfiguration:pdfConfig completionHandler:^(NSData * _Nullable pdfData, NSError * _Nullable error) {
                            if (pdfData && pdfData.length > 0) {
                                NSError *err = nil;
                                [pdfData writeToURL:destURL options:NSDataWritingAtomic error:&err];
                                [self sendJsonCallback:@"__macPdfCallback" payload:@{
                                    @"success": @YES,
                                    @"filename": destURL.lastPathComponent ?: suggestedFilename
                                }];
                            } else {
                                [self sendJsonCallback:@"__macPdfCallback" payload:@{ @"error": @"Failed to generate PDF" }];
                            }
                        }];
                    });
                } else {
                    [self sendJsonCallback:@"__macPdfCallback" payload:@{ @"cancelled": @YES }];
                }
            }
        });
    } else if ([message.name isEqualToString:@"nativeSaveDatabase"]) {
        NSString *jsonString = nil;
        if ([message.body isKindOfClass:[NSString class]]) {
            jsonString = (NSString *)message.body;
        } else if ([NSJSONSerialization isValidJSONObject:message.body]) {
            NSData *jsonData = [NSJSONSerialization dataWithJSONObject:message.body options:NSJSONWritingPrettyPrinted error:nil];
            if (jsonData) {
                jsonString = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
            }
        }
        if (jsonString && jsonString.length > 0) {
            NSString *dbPath = [self databaseFilePath];
            NSError *err = nil;
            BOOL success = [jsonString writeToFile:dbPath atomically:YES encoding:NSUTF8StringEncoding error:&err];
            if (!success) {
                NSLog(@"Failed to save database: %@", err);
            }
        }
    } else if ([message.name isEqualToString:@"nativeLoadDatabase"]) {
        [self injectDatabaseToWebView:self.webView];
    } else if ([message.name isEqualToString:@"nativeGoogleAuth"]) {
        NSDictionary *dict = [message.body isKindOfClass:[NSDictionary class]] ? (NSDictionary *)message.body : @{};
        NSString *clientId = dict[@"clientId"] ?: @"786851092864-sottu7l3vc3pg2pk9cf27gmkj5ik1b6s.apps.googleusercontent.com";
        [self startLocalOAuthServerWithClientId:clientId];
    } else if ([message.name isEqualToString:@"nativeApplyOtaUpdate"]) {
        NSDictionary *dict = [message.body isKindOfClass:[NSDictionary class]] ? (NSDictionary *)message.body : @{};
        [self applyOtaUpdateWithDict:dict];
    } else if ([message.name isEqualToString:@"nativeOtaHealthy"]) {
        [[NSFileManager defaultManager] removeItemAtPath:[self otaPendingMarkerPath] error:nil];
    }
}

- (void)stopLocalOAuthServer {
    self.isListeningAuth = NO;
    if (self.serverSocket > 0) {
        close(self.serverSocket);
        self.serverSocket = -1;
    }
}

- (void)startLocalOAuthServerWithClientId:(NSString *)clientId {
    [self stopLocalOAuthServer];

    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return;

    int opt = 1;
    setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

    struct sockaddr_in sin;
    memset(&sin, 0, sizeof(sin));
    sin.sin_family = AF_INET;
    sin.sin_port = htons(42815);
    sin.sin_addr.s_addr = inet_addr("127.0.0.1");

    if (bind(sock, (struct sockaddr *)&sin, sizeof(sin)) < 0) {
        close(sock);
        NSLog(@"Failed to bind port 42815");
        return;
    }

    if (listen(sock, 5) < 0) {
        close(sock);
        return;
    }

    self.serverSocket = sock;
    self.isListeningAuth = YES;

    NSString *scope = @"https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
    NSString *escapedScope = [scope stringByAddingPercentEncodingWithAllowedCharacters:[NSCharacterSet URLQueryAllowedCharacterSet]];
    NSString *authURLStr = [NSString stringWithFormat:@"https://accounts.google.com/o/oauth2/v2/auth?client_id=%@&redirect_uri=http://127.0.0.1:42815&response_type=token&scope=%@", clientId, escapedScope];

    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:authURLStr]];

    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        while (self.isListeningAuth) {
            struct sockaddr_in clientAddr;
            socklen_t clientLen = sizeof(clientAddr);
            int clientSock = accept(self.serverSocket, (struct sockaddr *)&clientAddr, &clientLen);
            if (clientSock < 0) break;

            char buffer[8192];
            ssize_t bytesRead = read(clientSock, buffer, sizeof(buffer) - 1);
            if (bytesRead > 0) {
                buffer[bytesRead] = '\0';
                NSString *request = [NSString stringWithUTF8String:buffer];

                if ([request containsString:@"/token?"] || [request containsString:@"access_token="]) {
                    NSString *token = nil;
                    NSRange tokenRange = [request rangeOfString:@"access_token="];
                    if (tokenRange.location != NSNotFound) {
                        NSString *after = [request substringFromIndex:tokenRange.location + tokenRange.length];
                        NSRange endRange = [after rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"& \r\n"]];
                        if (endRange.location != NSNotFound) {
                            token = [after substringToIndex:endRange.location];
                        } else {
                            token = after;
                        }
                    }

                    const char *resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nOK";
                    write(clientSock, resp, strlen(resp));
                    close(clientSock);

                    if (token && token.length > 0) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                            NSData *tokJson = [NSJSONSerialization dataWithJSONObject:@[token] options:0 error:nil];
                            NSString *tokArr = tokJson ? [[NSString alloc] initWithData:tokJson encoding:NSUTF8StringEncoding] : @"[\"\"]";
                            NSString *js = [NSString stringWithFormat:@"if (window.__onGoogleDriveAuthSuccess) window.__onGoogleDriveAuthSuccess((%@)[0]);", tokArr];
                            [self.webView evaluateJavaScript:js completionHandler:nil];
                            [self.window makeKeyAndOrderFront:nil];
                            [NSApp activateIgnoringOtherApps:YES];
                        });
                        [self stopLocalOAuthServer];
                        break;
                    }
                } else {
                    NSString *html = @"<!DOCTYPE html>"
                    "<html><head><meta charset='utf-8'><title>เชื่อมต่อสำเร็จ</title>"
                    "<meta name='viewport' content='width=device-width, initial-scale=1'>"
                    "<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;color:#1e293b;}"
                    ".card{background:white;padding:36px;border-radius:20px;box-shadow:0 10px 25px rgba(0,0,0,0.06);text-align:center;max-width:400px;border:1px solid #e2e8f0;}"
                    "h2{color:#16a34a;margin:12px 0 8px;font-size:20px;}p{font-size:13px;color:#64748b;margin:0 0 16px;line-height:1.6;}"
                    ".badge{display:inline-block;padding:4px 12px;background:#dcfce7;color:#15803d;border-radius:30px;font-weight:bold;font-size:11px;}"
                    "</style></head><body>"
                    "<div class='card'>"
                    "<div class='badge'>OT Tracker</div>"
                    "<h2>✅ เชื่อมต่อ Google Drive สำเร็จ!</h2>"
                    "<p>ระบบกำลังซิงค์ข้อมูลกลับไปยังโปรแกรม OT Tracker บนเครื่อง Mac ของคุณ<br>คุณสามารถปิดหน้าต่างนี้ได้ทันทีครับ</p>"
                    "</div>"
                    "<script>"
                    "const hash = window.location.hash.substring(1);"
                    "if (hash) {"
                    "  fetch('/token?' + hash).then(() => setTimeout(() => window.close(), 1500));"
                    "} else {"
                    "  const params = new URLSearchParams(window.location.search);"
                    "  if (params.get('access_token')) {"
                    "    fetch('/token?' + params.toString()).then(() => setTimeout(() => window.close(), 1500));"
                    "  }"
                    "}"
                    "</script></body></html>";

                    NSData *htmlData = [html dataUsingEncoding:NSUTF8StringEncoding];
                    NSString *header = [NSString stringWithFormat:@"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: %lu\r\nConnection: close\r\n\r\n", (unsigned long)htmlData.length];
                    write(clientSock, [header UTF8String], strlen([header UTF8String]));
                    write(clientSock, htmlData.bytes, htmlData.length);
                    close(clientSock);
                }
            } else {
                close(clientSock);
            }
        }
    });
}

- (void)setupMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"OT Tracker"];
    [appMenu addItemWithTitle:@"เกี่ยวกับระบบบันทึก OT" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"ซ่อน OT Tracker" action:@selector(hide:) keyEquivalent:@"h"];
    NSMenuItem *hideOthers = [[NSMenuItem alloc] initWithTitle:@"ซ่อนหน้าต่างอื่น" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    hideOthers.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [appMenu addItem:hideOthers];
    [appMenu addItemWithTitle:@"แสดงทั้งหมด" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"ออกจาก OT Tracker" action:@selector(terminate:) keyEquivalent:@"q"];
    [appMenuItem setSubmenu:appMenu];
    [mainMenu addItem:appMenuItem];

    NSMenuItem *fileMenuItem = [[NSMenuItem alloc] init];
    NSMenu *fileMenu = [[NSMenu alloc] initWithTitle:@"ไฟล์ (File)"];
    [fileMenu addItemWithTitle:@"พิมพ์เอกสาร (Print)..." action:@selector(printAction:) keyEquivalent:@"p"];
    [fileMenuItem setSubmenu:fileMenu];
    [mainMenu addItem:fileMenuItem];

    NSMenuItem *editMenuItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"แก้ไข (Edit)"];
    [editMenu addItemWithTitle:@"ยกเลิก (Undo)" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redo = [[NSMenuItem alloc] initWithTitle:@"ทำซ้ำ (Redo)" action:@selector(redo:) keyEquivalent:@"Z"];
    [editMenu addItem:redo];
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"ตัด (Cut)" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"คัดลอก (Copy)" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"วาง (Paste)" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"เลือกทั้งหมด (Select All)" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];
    [mainMenu addItem:editMenuItem];

    NSMenuItem *viewMenuItem = [[NSMenuItem alloc] init];
    NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"มุมมอง (View)"];
    [viewMenu addItemWithTitle:@"โหลดใหม่ (Reload)" action:@selector(reloadAction:) keyEquivalent:@"r"];
    [viewMenu addItemWithTitle:@"เต็มจอ (Full Screen)" action:@selector(toggleFullScreen:) keyEquivalent:@"f"];
    [viewMenuItem setSubmenu:viewMenu];
    [mainMenu addItem:viewMenuItem];

    NSMenuItem *windowMenuItem = [[NSMenuItem alloc] init];
    NSMenu *windowMenu = [[NSMenu alloc] initWithTitle:@"หน้าต่าง (Window)"];
    [windowMenu addItemWithTitle:@"ย่อหน้าต่าง (Minimize)" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [windowMenu addItemWithTitle:@"ขยายหน้าต่าง (Zoom)" action:@selector(performZoom:) keyEquivalent:@""];
    [windowMenuItem setSubmenu:windowMenu];
    [mainMenu addItem:windowMenuItem];

    [NSApp setMainMenu:mainMenu];
}

- (void)reloadAction:(id)sender {
    [self.webView reload];
}

- (void)printAction:(id)sender {
    NSPrintInfo *printInfo = [NSPrintInfo sharedPrintInfo];
    NSPrintOperation *op = [self.webView printOperationWithPrintInfo:printInfo];
    op.showsPrintPanel = YES;
    [op runOperationModalForWindow:self.window delegate:nil didRunSelector:nil contextInfo:nil];
}

@end

int main(int argc, const char * argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        AppDelegate *delegate = [[AppDelegate alloc] init];
        [app setDelegate:delegate];
        [app run];
    }
    return 0;
}

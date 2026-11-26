# Android → ArkTS API mapping

[Documentation index](../docs/README.md) · [简体中文](api-mapping.md)

> English reference only. The generator reads `rules/api-mapping.md` exclusively; editing this file does **not** change `rules/android-equivalence.json`.
`rules/api-mapping.md` is the single source of truth (generated JSON, schema 2, with `sourceSha256`); rerun `node cli/arkts-query.ts --build|--refresh` after editing that file.

- One mapping per row; columns are fixed as `Android | HarmonyOS | kind | automation | note`.
- The `HarmonyOS` column holds only a bare symbol, a kit path, or an architecture-level target expression — **no prose**; put explanations in `note` (the parser rejects prose there).
- `kind` describes the **Android-side shape**, not the target side: `symbol` (importable symbol, matched at import level by import path/simpleName) / `method` (call form: entries containing `(` match only at call sites and never at import level; if the Android side is written as a bare symbol without `(`, it still participates in the simpleName fallback at import level — deliberate defensive behaviour so a weak mapping never hides an importable symbol) / `architecture` (needs an architecture-level replacement) / `none` (no counterpart).
  - Example: the Android side of `SharedPreferences` is a class name → `symbol`; tagging it `method` would lose the import-path hit and leave only the simpleName fallback, so the Android-side shape decides. The Android side of `Charset.forName("GBK")` is a call form → `method`.
- `automation` enum: `measured` (verified by real runs) / `inferred` (inferred, not measured) / `manual-only` (manual work only).
- `measured` means the symbol exists **and** its semantics and shape have both been checked; finding only the symbol is not enough to mark `measured`, and anything semantically doubtful is `inferred`.
- A `note` starting with `DEPRECATED:` marks a deprecated mapping: the parser sets `deprecated=true` and strips the prefix (no extra column).
- Tables produced by the generator carry no `match` field; `match` (`exact` | `regex`) is for hand-written temporary mappings only and is not a stable contract.
- Rows with `kind=none` live in the "No counterpart (manual)" section: each row generates both a mapping (`kind=none`, `automation=manual-only`, harmony recorded as `—`) and a `manualRules` entry.

## Data

| Android | HarmonyOS | kind | automation | note |
|---|---|---|---|---|
| `RoomDatabase` | `relationalStore.RdbStore` | symbol | measured | The Promise forms of `executeSql/querySql` are the least trouble |
| `@Entity` fields | `CREATE TABLE DDL` | architecture | inferred | Room entities can be scripted into SQL; field types and indexes still need manual review |
| `SharedPreferences` | `preferences.Preferences` | symbol | measured | Obtain the `Preferences` instance via `getPreferences(context, name)` and do `get`/`put`/`flush` on that instance |
| `java.io.File` | `fileIo` | symbol | inferred | No path type: paths become plain strings and file/directory operations go through `fileIo.*` module functions; `fileIo.File` is an opened file handle (holding an fd), not a path object |
| `ZipInputStream` | `zlib.decompressFile` | symbol | inferred | Whole-archive extraction to disk only; no streaming per-entry read, so per-entry handling needs its own unzip logic |
| `XmlPullParser` | `xml.XmlPullParser` | symbol | measured | From `@kit.ArkTS`; see pitfalls |
| `Charset.forName("GBK")` | `util.TextDecoder.create` | method | inferred | The argument is a `Uint8Array` and the charset name is passed as a parameter (e.g. `'gbk'`), so replacement needs manual confirmation |
| `Activity` | `UIAbility` | symbol | measured | Also needs `windowStage.loadContent` and lifecycle rework |
| `Intent` navigation | `Navigation + NavPathStack` | architecture | measured | `router` is deprecated |
| Compose `LazyColumn` | `List + LazyForEach + IDataSource` | architecture | measured | Large data sets must use LazyForEach |
| `okhttp3.OkHttpClient` | `rcp.createSession` | architecture | measured | Replace the client instance with an RCP session; one-off requests can use http.createHttp |
| `okhttp3.Request` | `http.HttpRequestOptions` | architecture | measured | Split the request object into options: method/header/readTimeout/extraData |
| `okhttp3.Response` | `http.HttpResponse` | architecture | inferred | Read result/responseCode/header/cookies from the response |
| `okhttp3.Interceptor` | `rcp.Interceptor` | architecture | inferred | Implement `intercept()` and inject it via the interceptors of createSession |
| `java.net.HttpURLConnection` | `http.createHttp` | architecture | inferred | createHttp() is a module-level factory returning a request object, not an instance method; then call request(url, options) |
| `okhttp3.ConnectionPool` | `rcp.ConnectionConfiguration` | architecture | inferred | Pool semantics live in ConnectionConfiguration, not in createSession |
| `android.webkit.WebView` | `webview.WebviewController` | architecture | measured | The Web({src, controller}) component plus a controller |
| `android.webkit.WebSettings` | `Web` | architecture | inferred | Maps to Web component properties javaScriptAccess/domStorageAccess/fileAccess, not controller methods |
| `android.webkit.JavascriptInterface` | `registerJavaScriptProxy` | method | inferred | registerJavaScriptProxy(obj, name, methodList, asyncMethodList); the docs mark this interface as deprecated |
| `com.google.gson.JsonParser` | `JSON.parse` | method | measured | parse(text, reviver?, options?) |
| `com.google.gson.Gson` | `JSON` | architecture | measured | fromJson/toJson become JSON.parse/JSON.stringify |
| `java.io.InputStream` | `fileIo.readSync(fd, buffer)` | method | inferred | Get an fd from openSync and read it into an ArrayBuffer |
| `java.io.FileOutputStream` | `fileIo.writeSync(fd, buffer)` | method | inferred | Open with fileIo.OpenMode and then write to the fd |
| `android.os.Environment` | `Environment` | symbol | inferred | From `@kit.CoreFileKit`; getUserDownloadDir/getUserDesktopDir are 2in1 13+/tablet 26+ only and unavailable on phones; no external storage or mkdirs, use context.filesDir/cacheDir |
| `androidx.documentfile.provider.DocumentFile` | `fileIo` | architecture | inferred | Use fileIo directly on the URI returned by the picker; directory walks move to fileIo.listFile (argument shape still to be re-checked) |
| `androidx.datastore.core.DataStore` | `preferences` | architecture | inferred | DataStore persistence model ↔ preferences; the Preferences snapshot type has no direct counterpart |
| `android.net.Uri` | `uri.URI` | architecture | inferred | uri.URI parses per RFC3986 and exposes scheme/path; the picker returns a string URI and fileUri converts paths both ways |
| `android.content.Context` | `common.UIAbilityContext` | architecture | inferred | Use getContext()/getHostContext() inside a page; filesDir/cacheDir come from it |
| `androidx.activity.result.contract.ActivityResultContracts` | `picker` | architecture | inferred | No ActivityResult contract mechanism; call DocumentViewPicker directly for file picking (1:N, an import-level swap is not enough, manual splitting needed) |
| `androidx.activity.compose.rememberLauncherForActivityResult` | `picker` | architecture | inferred | Compose has no equivalent launcher; await the picker API directly and handle the returned array |
| `ContextCompat.checkSelfPermission` | `abilityAccessCtrl.checkAccessToken(tokenID, permissionName)` | method | inferred | Returns Promise<GrantStatus>; the tokenID comes from bundleManager.getBundleInfoForSelf |
| `ActivityCompat.requestPermissions` | `abilityAccessCtrl.requestPermissionsFromUser(context, permissionList)` | method | inferred | Returns Promise<PermissionRequestResult>; permissions must be declared in module.json5 first |
| `@Insert` | `relationalStore.RdbStore.insert` | architecture | inferred | Annotation-generated insert methods become imperative insert(table, values, conflict?) calls |
| `@PrimaryKey` | `CREATE TABLE DDL` | architecture | inferred | The CREATE TABLE SQL writes ID INTEGER PRIMARY KEY AUTOINCREMENT and runs through executeSql |
| `@Index` | `CREATE INDEX DDL` | architecture | inferred | Indexes become hand-written SQL; the CREATE INDEX syntax on ordinary tables is not confirmed word for word |
| `OnConflictStrategy` | `relationalStore.ConflictResolution` | symbol | inferred | Names only; the numbers do not correspond (Room REPLACE=1 vs HarmonyOS ON_CONFLICT_REPLACE=5), so re-pick by semantics |
| `Bitmap` | `image.PixelMap` | symbol | inferred | A pixel-data interface (interface); call release() when done |
| `BitmapFactory` | `image.createImageSource` | symbol | inferred | decodeFile/decodeStream become createImageSource(src).createPixelMap(opts) |
| `Canvas` | `drawing.Canvas` | symbol | measured | Offscreen drawing uses new drawing.Canvas(pixelmap); on-screen drawing uses CanvasRenderingContext2D |
| `Paint` | `drawing.Pen` | symbol | inferred | Pen handles strokes and Brush handles fills; split by purpose |
| `Color` | `common2D.Color` | symbol | inferred | Struct {alpha,red,green,blue}; no parseColor/argb static helpers; strings are not accepted |
| `Rect` | `common2D.Rect` | symbol | measured | {left,top,right,bottom} in px |
| `RectF` | `common2D.Rect` | symbol | measured | A float rectangle, the same type |
| `Typeface` | `drawing.Typeface` | symbol | inferred | Applied through drawing.Font.setTypeface(typeface) |
| `Drawable` | `DrawableDescriptor` | symbol | inferred | Resource-style descriptor only, not a drawable base class; dynamic Drawables must become PixelMap |
| `util.Base64` | `util.Base64Helper` | symbol | inferred | encodeToString/decodeSync; NO_WRAP/URL_SAFE have no matching parameters, pick the Type manually |

## No counterpart (manual)

No direct counterpart: these rows are `kind=none` / `automation=manual-only`, harmony is recorded as `—`, the reason is stated here and mirrored into `manualRules`.

| Android | Reason |
|---|---|
| `ContentProvider` / `MediaStore` | No direct equivalent; use a picker + sandbox copy |
| Compose `Text` | Declarative, but the layout/measure model differs — **cannot be auto-converted** |
| `com.google.gson.annotations.SerializedName` | Standard ArkTS has no annotation-based field-name binding, so fields must be aligned by hand |
| `kotlinx.serialization` | No @Serializable compiler plugin; TurboTrans is a third-party library |
| `android.provider.DocumentsContract` | No SAF contract/query API; the picker returns a URI string directly and there is no tree query interface |
| `@Dao` | No annotation processor or DAO generation; rewrite each interface method as RdbStore calls |
| `@Query` | No annotation; pass the SQL string straight to query/querySql and rewrite parameter binding by hand |
| `@ColumnInfo` | No column-metadata annotation; align column names manually and read by ResultSet column index |
| `com.google.gson.JsonObject` | Gson JsonObject has no counterpart class; carry parsed results in an interface/Record and rewrite value reads by hand |
| `okhttp3.MediaType.toMediaType` | The media type degrades to a Content-Type header string; there is no MediaType type |
| `okhttp3.RequestBody.toRequestBody` | The body goes into extraData; there is no RequestBody type |
| `org.json.JSONObject` | No mutable DOM counterpart; the JSON namespace only has parse/stringify/has/remove |

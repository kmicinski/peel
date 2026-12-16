
var Module = typeof Module != 'undefined' ? Module : {};
if (!Module['expectedDataFileDownloads']) Module['expectedDataFileDownloads'] = 0;
Module['expectedDataFileDownloads']++;
(() => {
  var isPthread = typeof ENVIRONMENT_IS_PTHREAD != 'undefined' && ENVIRONMENT_IS_PTHREAD;
  var isWasmWorker = typeof ENVIRONMENT_IS_WASM_WORKER != 'undefined' && ENVIRONMENT_IS_WASM_WORKER;
  if (isPthread || isWasmWorker) return;
  var isNode = typeof globalThis.process == 'object' && globalThis.process.versions && globalThis.process.versions.node && globalThis.process.type != 'renderer';
  function loadPackage(metadata) {
    var PACKAGE_NAME = "share.data";
    var REMOTE_PACKAGE_NAME = Module['locateFile'] ? Module['locateFile'](PACKAGE_NAME, '') : PACKAGE_NAME;
    var REMOTE_PACKAGE_SIZE = metadata['remote_package_size'];
    async function fetchRemotePackage(packageName) {
      if (isNode) { return new Uint8Array(require('fs').readFileSync(packageName)).buffer; }
      var response = await fetch(packageName);
      if (!response.ok) throw new Error(response.status + ': ' + response.url);
      return await response.arrayBuffer();
    }

    // --- IndexedDB preload cache (emscripten file_packager --use-preload-cache) -
    var PACKAGE_UUID = metadata['package_uuid'];
    // Cache key: the path the package lives at, so two pages on the same origin
    // serving different payloads don't collide. Mirrors file_packager's PACKAGE_PATH.
    var PACKAGE_PATH = '';
    if (typeof window === 'object') {
      PACKAGE_PATH = window['encodeURIComponent'](window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/')) + '/');
    } else if (typeof location !== 'undefined') {
      PACKAGE_PATH = encodeURIComponent(location.pathname.substring(0, location.pathname.lastIndexOf('/')) + '/');
    }
    var IDB_RO = 'readonly', IDB_RW = 'readwrite';
    var DB_NAME = 'EM_PRELOAD_CACHE', DB_VERSION = 1;
    var METADATA_STORE_NAME = 'METADATA', PACKAGE_STORE_NAME = 'PACKAGES';
    // Chromium caps per-entry IndexedDB size, so payloads are stored in 64MB chunks.
    var CHUNK_SIZE = 64 * 1024 * 1024;
    function openDatabase() {
      return new Promise((resolve, reject) => {
        if (typeof indexedDB == 'undefined') { reject(new Error('no IndexedDB')); return; }
        var openRequest = indexedDB.open(DB_NAME, DB_VERSION);
        openRequest.onupgradeneeded = (event) => {
          var db = event.target.result;
          if (db.objectStoreNames.contains(PACKAGE_STORE_NAME)) db.deleteObjectStore(PACKAGE_STORE_NAME);
          db.createObjectStore(PACKAGE_STORE_NAME);
          if (db.objectStoreNames.contains(METADATA_STORE_NAME)) db.deleteObjectStore(METADATA_STORE_NAME);
          db.createObjectStore(METADATA_STORE_NAME);
        };
        openRequest.onsuccess = (event) => resolve(event.target.result);
        openRequest.onerror = reject;
      });
    }
    function checkCachedPackage(db, packageName) {
      return new Promise((resolve, reject) => {
        var transaction = db.transaction([METADATA_STORE_NAME], IDB_RO);
        var getRequest = transaction.objectStore(METADATA_STORE_NAME).get('metadata/' + packageName);
        getRequest.onsuccess = (event) => {
          var result = event.target.result;
          resolve(result && PACKAGE_UUID === result['uuid'] ? result : null);
        };
        getRequest.onerror = reject;
      });
    }
    function fetchCachedPackage(db, packageName, meta) {
      return new Promise((resolve, reject) => {
        var transaction = db.transaction([PACKAGE_STORE_NAME], IDB_RO);
        var packages = transaction.objectStore(PACKAGE_STORE_NAME);
        var chunkCount = meta['chunkCount'], chunksDone = 0, totalSize = 0, chunks = new Array(chunkCount);
        for (var chunkId = 0; chunkId < chunkCount; chunkId++) {
          (function (chunkId) {
            var getRequest = packages.get('package/' + packageName + '/' + chunkId);
            getRequest.onsuccess = (event) => {
              if (!event.target.result) { reject('CachedPackageNotFound for: ' + packageName); return; }
              if (chunkCount == 1) { resolve(event.target.result); return; }
              chunks[chunkId] = event.target.result;
              totalSize += event.target.result.byteLength;
              if (++chunksDone == chunkCount) {
                var tempTyped = new Uint8Array(totalSize), byteOffset = 0;
                for (var i = 0; i < chunkCount; i++) { tempTyped.set(new Uint8Array(chunks[i]), byteOffset); byteOffset += chunks[i].byteLength; }
                resolve(tempTyped.buffer);
              }
            };
            getRequest.onerror = reject;
          })(chunkId);
        }
      });
    }
    function cacheRemotePackage(db, packageName, packageData, packageMeta) {
      return new Promise((resolve, reject) => {
        var packages = db.transaction([PACKAGE_STORE_NAME], IDB_RW).objectStore(PACKAGE_STORE_NAME);
        var chunkCount = Math.ceil(packageData.byteLength / CHUNK_SIZE), finishedChunks = 0, sliceStart = 0;
        for (var chunkId = 0; chunkId < chunkCount; chunkId++) {
          var nextSliceStart = sliceStart + CHUNK_SIZE;
          var putRequest = packages.put(packageData.slice(sliceStart, nextSliceStart), 'package/' + packageName + '/' + chunkId);
          sliceStart = nextSliceStart;
          putRequest.onsuccess = (event) => {
            if (++finishedChunks == chunkCount) {
              var meta = db.transaction([METADATA_STORE_NAME], IDB_RW).objectStore(METADATA_STORE_NAME);
              var putMeta = meta.put({ 'uuid': packageMeta.uuid, 'chunkCount': chunkCount }, 'metadata/' + packageName);
              putMeta.onsuccess = () => resolve(packageData);
              putMeta.onerror = reject;
            }
          };
          putRequest.onerror = reject;
        }
      });
    }

    function runWithFS(Module) {
      // The runtime (racket-web.js) is instantiated AFTER this loader is
      // imported, so FS_createPath / FS / addRunDependency only exist now, in
      // preRun -- never at import time. (See shell-worker.js import order.)
Module['FS_createPath']("/", "pkgs", true, true);
Module['FS_createPath']("/", "share", true, true);
Module['FS_createPath']("/pkgs", "base", true, true);
Module['FS_createPath']("/pkgs", "racket-lib", true, true);
Module['FS_createPath']("/share", "pkgs", true, true);
Module['FS_createPath']("/share/pkgs", "compiler-lib", true, true);
Module['FS_createPath']("/share/pkgs", "rackunit-lib", true, true);
Module['FS_createPath']("/share/pkgs", "scheme-lib", true, true);
Module['FS_createPath']("/share/pkgs", "testing-util-lib", true, true);
Module['FS_createPath']("/share/pkgs", "zo-lib", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib", "compiler", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib", "launcher", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib", "raco", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib", "setup", true, true);
Module['FS_createPath']("/share/pkgs/rackunit-lib", "rackunit", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib", "scheme", true, true);
Module['FS_createPath']("/share/pkgs/testing-util-lib", "rackunit", true, true);
Module['FS_createPath']("/share/pkgs/zo-lib", "compiler", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler", "commands", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler", "demodularizer", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler", "private", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/launcher", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/raco", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/setup", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/rackunit-lib/rackunit", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/rackunit-lib/rackunit", "private", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "base", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "exists", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "gui", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "load", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "private", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "signature", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "unit", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme", "unsafe", true, true);
Module['FS_createPath']("/share/pkgs/testing-util-lib/rackunit", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/zo-lib/compiler", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/zo-lib/compiler", "private", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler/commands", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler/demodularizer", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/compiler-lib/compiler/private", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/rackunit-lib/rackunit/private", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/base", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/exists", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/exists", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/gui", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/lang", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/load", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/private", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/private", "provider", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/signature", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/unit", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/unit", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/unsafe", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/zo-lib/compiler/private", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/base/lang", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/exists/lang", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/load/lang", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/private/provider", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/private/provider", "lang", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/signature/lang", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/unit/lang", "compiled", true, true);
Module['FS_createPath']("/share/pkgs/scheme-lib/scheme/private/provider/lang", "compiled", true, true);
      for (var file of metadata['files']) Module['addRunDependency']('fp ' + file['filename']);
      Module['addRunDependency']('datafile_' + PACKAGE_NAME);
      function processPackageData(arrayBuffer) {
        var byteArray = new Uint8Array(arrayBuffer);
        for (var file of metadata['files']) {
          var data = byteArray.subarray(file['start'], file['end']);
          Module['FS_createDataFile'](file['filename'], null, data, true, true, true);
          Module['removeRunDependency']('fp ' + file['filename']);
        }
        Module['removeRunDependency']('datafile_' + PACKAGE_NAME);
      }
      var fetched = Module['getPreloadedPackage'] ? Module['getPreloadedPackage'](REMOTE_PACKAGE_NAME, REMOTE_PACKAGE_SIZE) : null;
      if (fetched) { processPackageData(fetched); return; }
      // Node and any browser without IndexedDB: plain fetch, no cache.
      if (isNode || typeof indexedDB == 'undefined' || !PACKAGE_UUID) {
        fetchRemotePackage(REMOTE_PACKAGE_NAME).then(processPackageData);
        return;
      }
      // Browser: serve from the IndexedDB preload cache, populating it on a miss.
      // Any cache error falls back to a direct fetch so loading never depends on IDB.
      var cacheKey = PACKAGE_PATH + PACKAGE_NAME;
      (async () => {
        try {
          var db = await openDatabase();
          var pkgMeta = await checkCachedPackage(db, cacheKey);
          if (pkgMeta) {
            processPackageData(await fetchCachedPackage(db, cacheKey, pkgMeta));
          } else {
            var packageData = await fetchRemotePackage(REMOTE_PACKAGE_NAME);
            try { processPackageData(await cacheRemotePackage(db, cacheKey, packageData, { uuid: PACKAGE_UUID })); }
            catch (e) { console.error(e); processPackageData(packageData); }
          }
        } catch (e) {
          console.error(e);
          console.error('falling back to default preload behavior');
          processPackageData(await fetchRemotePackage(REMOTE_PACKAGE_NAME));
        }
      })();
    }
    if (Module['calledRun']) { runWithFS(Module); }
    else { (Module['preRun'] = Module['preRun'] || []).push(runWithFS); }
  }
  loadPackage({"files":[{"end":0,"filename":"/share/pkgs/.LOCKpkgs.rktd","start":0},{"end":149,"filename":"/share/pkgs/pkgs.rktd","start":0},{"end":695,"filename":"/pkgs/base/LICENSE","start":234},{"end":1588,"filename":"/pkgs/base/info.rkt","start":695},{"end":2049,"filename":"/pkgs/racket-lib/LICENSE","start":1588},{"end":3282,"filename":"/pkgs/racket-lib/info.rkt","start":2049},{"end":3527,"filename":"/share/links.rktd","start":3282},{"end":3988,"filename":"/share/pkgs/compiler-lib/LICENSE","start":3527},{"end":19075,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/decompile_rkt.zo","start":3988},{"end":28180,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/exe-dir_rkt.zo","start":19075},{"end":48630,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/exe_rkt.zo","start":28180},{"end":64631,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/expand_rkt.zo","start":48630},{"end":86849,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/make_rkt.zo","start":64631},{"end":100780,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/pack_rkt.zo","start":86849},{"end":106861,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/read_rkt.zo","start":100780},{"end":246393,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/test_rkt.zo","start":106861},{"end":266061,"filename":"/share/pkgs/compiler-lib/compiler/commands/compiled/unpack_rkt.zo","start":246393},{"end":267044,"filename":"/share/pkgs/compiler-lib/compiler/commands/info.rkt","start":266061},{"end":281605,"filename":"/share/pkgs/compiler-lib/compiler/compiled/bundle-dist_rkt.zo","start":267044},{"end":295966,"filename":"/share/pkgs/compiler-lib/compiler/compiled/compiler-unit_rkt.zo","start":281605},{"end":383435,"filename":"/share/pkgs/compiler-lib/compiler/compiled/decompile_rkt.zo","start":295966},{"end":431946,"filename":"/share/pkgs/compiler-lib/compiler/compiled/demod_rkt.zo","start":383435},{"end":442968,"filename":"/share/pkgs/compiler-lib/compiler/compiled/embed-sig_rkt.zo","start":431946},{"end":458588,"filename":"/share/pkgs/compiler-lib/compiler/compiled/embed-unit_rkt.zo","start":442968},{"end":472221,"filename":"/share/pkgs/compiler-lib/compiler/compiled/option-unit_rkt.zo","start":458588},{"end":483759,"filename":"/share/pkgs/compiler-lib/compiler/compiled/sig_rkt.zo","start":472221},{"end":497128,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/at-phase-level_rkt.zo","start":483759},{"end":508124,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/batch_rkt.zo","start":497128},{"end":515319,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/binding-lookup_rkt.zo","start":508124},{"end":535412,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/binding_rkt.zo","start":515319},{"end":571913,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/bundle_rkt.zo","start":535412},{"end":589116,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/deshadow_rkt.zo","start":571913},{"end":625095,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/gc_rkt.zo","start":589116},{"end":637238,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/import-name_rkt.zo","start":625095},{"end":650875,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/import_rkt.zo","start":637238},{"end":669730,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/linklet_rkt.zo","start":650875},{"end":680928,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/log_rkt.zo","start":669730},{"end":713975,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/main_rkt.zo","start":680928},{"end":737916,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/merge_rkt.zo","start":713975},{"end":752448,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/merged_rkt.zo","start":737916},{"end":761089,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/module-path_rkt.zo","start":752448},{"end":806429,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/module_rkt.zo","start":761089},{"end":822832,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/name_rkt.zo","start":806429},{"end":840912,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/one-mod_rkt.zo","start":822832},{"end":872865,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/pane_rkt.zo","start":840912},{"end":880532,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/path-submod_rkt.zo","start":872865},{"end":900538,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/provide_rkt.zo","start":880532},{"end":922096,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/remap_rkt.zo","start":900538},{"end":938073,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/run_rkt.zo","start":922096},{"end":961939,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/runs_rkt.zo","start":938073},{"end":994343,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/simplify_rkt.zo","start":961939},{"end":1015005,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/syntax_rkt.zo","start":994343},{"end":1022377,"filename":"/share/pkgs/compiler-lib/compiler/demodularizer/compiled/write_rkt.zo","start":1015005},{"end":1022440,"filename":"/share/pkgs/compiler-lib/compiler/info.rkt","start":1022377},{"end":1048506,"filename":"/share/pkgs/compiler-lib/compiler/private/compiled/chez_rkt.zo","start":1022440},{"end":1079680,"filename":"/share/pkgs/compiler-lib/compiler/private/compiled/deserialize_rkt.zo","start":1048506},{"end":1097446,"filename":"/share/pkgs/compiler-lib/compiler/private/compiled/language_rkt.zo","start":1079680},{"end":1097934,"filename":"/share/pkgs/compiler-lib/info.rkt","start":1097446},{"end":1111851,"filename":"/share/pkgs/compiler-lib/launcher/compiled/launcher-sig_rkt.zo","start":1097934},{"end":1130122,"filename":"/share/pkgs/compiler-lib/launcher/compiled/launcher-unit_rkt.zo","start":1111851},{"end":1130185,"filename":"/share/pkgs/compiler-lib/launcher/info.rkt","start":1130122},{"end":1146069,"filename":"/share/pkgs/compiler-lib/raco/compiled/testing_rkt.zo","start":1130185},{"end":1146132,"filename":"/share/pkgs/compiler-lib/raco/info.rkt","start":1146069},{"end":1159187,"filename":"/share/pkgs/compiler-lib/setup/compiled/option-sig_rkt.zo","start":1146132},{"end":1174665,"filename":"/share/pkgs/compiler-lib/setup/compiled/option-unit_rkt.zo","start":1159187},{"end":1187379,"filename":"/share/pkgs/compiler-lib/setup/compiled/setup-unit_rkt.zo","start":1174665},{"end":1187442,"filename":"/share/pkgs/compiler-lib/setup/info.rkt","start":1187379},{"end":1187872,"filename":"/share/pkgs/rackunit-lib/info.rkt","start":1187442},{"end":1187968,"filename":"/share/pkgs/rackunit-lib/rackunit/HISTORY.txt","start":1187872},{"end":1197140,"filename":"/share/pkgs/rackunit-lib/rackunit/compiled/main_rkt.zo","start":1187968},{"end":1224786,"filename":"/share/pkgs/rackunit-lib/rackunit/compiled/text-ui_rkt.zo","start":1197140},{"end":1224849,"filename":"/share/pkgs/rackunit-lib/rackunit/info.rkt","start":1224786},{"end":1271935,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/base_rkt.zo","start":1224849},{"end":1390828,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/check-info_rkt.zo","start":1271935},{"end":1486529,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/check_rkt.zo","start":1390828},{"end":1493664,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/equal-within_rkt.zo","start":1486529},{"end":1547771,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/format_rkt.zo","start":1493664},{"end":1573374,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/location_rkt.zo","start":1547771},{"end":1592470,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/result_rkt.zo","start":1573374},{"end":1621074,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/test-case_rkt.zo","start":1592470},{"end":1649217,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/test-suite_rkt.zo","start":1621074},{"end":1670055,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/test_rkt.zo","start":1649217},{"end":1697189,"filename":"/share/pkgs/rackunit-lib/rackunit/private/compiled/util_rkt.zo","start":1670055},{"end":1697650,"filename":"/share/pkgs/scheme-lib/LICENSE","start":1697189},{"end":1698453,"filename":"/share/pkgs/scheme-lib/README.md","start":1697650},{"end":1698789,"filename":"/share/pkgs/scheme-lib/info.rkt","start":1698453},{"end":1704681,"filename":"/share/pkgs/scheme-lib/scheme/base/lang/compiled/reader_rkt.zo","start":1698789},{"end":1707497,"filename":"/share/pkgs/scheme-lib/scheme/compiled/async-channel_rkt.zo","start":1704681},{"end":1758071,"filename":"/share/pkgs/scheme-lib/scheme/compiled/base_rkt.zo","start":1707497},{"end":1760645,"filename":"/share/pkgs/scheme-lib/scheme/compiled/bool_rkt.zo","start":1758071},{"end":1768274,"filename":"/share/pkgs/scheme-lib/scheme/compiled/class_rkt.zo","start":1760645},{"end":1770764,"filename":"/share/pkgs/scheme-lib/scheme/compiled/cmdline_rkt.zo","start":1768274},{"end":1778997,"filename":"/share/pkgs/scheme-lib/scheme/compiled/contract_rkt.zo","start":1770764},{"end":1781868,"filename":"/share/pkgs/scheme-lib/scheme/compiled/control_rkt.zo","start":1778997},{"end":1784730,"filename":"/share/pkgs/scheme-lib/scheme/compiled/date_rkt.zo","start":1781868},{"end":1788769,"filename":"/share/pkgs/scheme-lib/scheme/compiled/dict_rkt.zo","start":1784730},{"end":1791246,"filename":"/share/pkgs/scheme-lib/scheme/compiled/enter_rkt.zo","start":1788769},{"end":1793725,"filename":"/share/pkgs/scheme-lib/scheme/compiled/fasl_rkt.zo","start":1791246},{"end":1797205,"filename":"/share/pkgs/scheme-lib/scheme/compiled/file_rkt.zo","start":1793725},{"end":1800423,"filename":"/share/pkgs/scheme-lib/scheme/compiled/fixnum_rkt.zo","start":1797205},{"end":1803595,"filename":"/share/pkgs/scheme-lib/scheme/compiled/flonum_rkt.zo","start":1800423},{"end":1829512,"filename":"/share/pkgs/scheme-lib/scheme/compiled/foreign_rkt.zo","start":1803595},{"end":1832231,"filename":"/share/pkgs/scheme-lib/scheme/compiled/function_rkt.zo","start":1829512},{"end":1834970,"filename":"/share/pkgs/scheme-lib/scheme/compiled/future_rkt.zo","start":1832231},{"end":1837575,"filename":"/share/pkgs/scheme-lib/scheme/compiled/generator_rkt.zo","start":1834970},{"end":1840029,"filename":"/share/pkgs/scheme-lib/scheme/compiled/help_rkt.zo","start":1837575},{"end":1842558,"filename":"/share/pkgs/scheme-lib/scheme/compiled/include_rkt.zo","start":1840029},{"end":1919652,"filename":"/share/pkgs/scheme-lib/scheme/compiled/init_rkt.zo","start":1842558},{"end":1925455,"filename":"/share/pkgs/scheme-lib/scheme/compiled/language-info_rkt.zo","start":1919652},{"end":1928954,"filename":"/share/pkgs/scheme-lib/scheme/compiled/list_rkt.zo","start":1925455},{"end":1945123,"filename":"/share/pkgs/scheme-lib/scheme/compiled/load_rkt.zo","start":1928954},{"end":1947581,"filename":"/share/pkgs/scheme-lib/scheme/compiled/local_rkt.zo","start":1945123},{"end":2035735,"filename":"/share/pkgs/scheme-lib/scheme/compiled/main_rkt.zo","start":1947581},{"end":2038954,"filename":"/share/pkgs/scheme-lib/scheme/compiled/match_rkt.zo","start":2035735},{"end":2041792,"filename":"/share/pkgs/scheme-lib/scheme/compiled/math_rkt.zo","start":2038954},{"end":2053491,"filename":"/share/pkgs/scheme-lib/scheme/compiled/nest_rkt.zo","start":2041792},{"end":2056197,"filename":"/share/pkgs/scheme-lib/scheme/compiled/path_rkt.zo","start":2053491},{"end":2059119,"filename":"/share/pkgs/scheme-lib/scheme/compiled/place_rkt.zo","start":2056197},{"end":2062792,"filename":"/share/pkgs/scheme-lib/scheme/compiled/port_rkt.zo","start":2059119},{"end":2068534,"filename":"/share/pkgs/scheme-lib/scheme/compiled/pretty_rkt.zo","start":2062792},{"end":2071347,"filename":"/share/pkgs/scheme-lib/scheme/compiled/promise_rkt.zo","start":2068534},{"end":2073876,"filename":"/share/pkgs/scheme-lib/scheme/compiled/provide-syntax_rkt.zo","start":2071347},{"end":2076692,"filename":"/share/pkgs/scheme-lib/scheme/compiled/provide-transform_rkt.zo","start":2073876},{"end":2079190,"filename":"/share/pkgs/scheme-lib/scheme/compiled/provide_rkt.zo","start":2076692},{"end":2081724,"filename":"/share/pkgs/scheme-lib/scheme/compiled/require-syntax_rkt.zo","start":2079190},{"end":2084681,"filename":"/share/pkgs/scheme-lib/scheme/compiled/require-transform_rkt.zo","start":2081724},{"end":2087229,"filename":"/share/pkgs/scheme-lib/scheme/compiled/require_rkt.zo","start":2084681},{"end":2090281,"filename":"/share/pkgs/scheme-lib/scheme/compiled/runtime-config_rkt.zo","start":2087229},{"end":2092962,"filename":"/share/pkgs/scheme-lib/scheme/compiled/runtime-path_rkt.zo","start":2090281},{"end":2095708,"filename":"/share/pkgs/scheme-lib/scheme/compiled/serialize_rkt.zo","start":2092962},{"end":2099724,"filename":"/share/pkgs/scheme-lib/scheme/compiled/set_rkt.zo","start":2095708},{"end":2102186,"filename":"/share/pkgs/scheme-lib/scheme/compiled/shared_rkt.zo","start":2099724},{"end":2104838,"filename":"/share/pkgs/scheme-lib/scheme/compiled/splicing_rkt.zo","start":2102186},{"end":2107498,"filename":"/share/pkgs/scheme-lib/scheme/compiled/string_rkt.zo","start":2104838},{"end":2110256,"filename":"/share/pkgs/scheme-lib/scheme/compiled/struct-info_rkt.zo","start":2107498},{"end":2112783,"filename":"/share/pkgs/scheme-lib/scheme/compiled/stxparam-exptime_rkt.zo","start":2110256},{"end":2115425,"filename":"/share/pkgs/scheme-lib/scheme/compiled/stxparam_rkt.zo","start":2112783},{"end":2117899,"filename":"/share/pkgs/scheme-lib/scheme/compiled/surrogate_rkt.zo","start":2115425},{"end":2120512,"filename":"/share/pkgs/scheme-lib/scheme/compiled/system_rkt.zo","start":2117899},{"end":2123215,"filename":"/share/pkgs/scheme-lib/scheme/compiled/tcp_rkt.zo","start":2120512},{"end":2125940,"filename":"/share/pkgs/scheme-lib/scheme/compiled/trace_rkt.zo","start":2123215},{"end":2128576,"filename":"/share/pkgs/scheme-lib/scheme/compiled/trait_rkt.zo","start":2125940},{"end":2131603,"filename":"/share/pkgs/scheme-lib/scheme/compiled/udp_rkt.zo","start":2128576},{"end":2134132,"filename":"/share/pkgs/scheme-lib/scheme/compiled/unit-exptime_rkt.zo","start":2131603},{"end":2143561,"filename":"/share/pkgs/scheme-lib/scheme/compiled/unit_rkt.zo","start":2134132},{"end":2146463,"filename":"/share/pkgs/scheme-lib/scheme/compiled/vector_rkt.zo","start":2143561},{"end":2282800,"filename":"/share/pkgs/scheme-lib/scheme/exists/compiled/lang_rkt.zo","start":2146463},{"end":2293250,"filename":"/share/pkgs/scheme-lib/scheme/exists/lang/compiled/reader_rkt.zo","start":2282800},{"end":2303617,"filename":"/share/pkgs/scheme-lib/scheme/gui/compiled/dynamic_rkt.zo","start":2293250},{"end":2303816,"filename":"/share/pkgs/scheme-lib/scheme/info.rkt","start":2303617},{"end":2309703,"filename":"/share/pkgs/scheme-lib/scheme/lang/compiled/reader_rkt.zo","start":2303816},{"end":2320143,"filename":"/share/pkgs/scheme-lib/scheme/load/lang/compiled/reader_rkt.zo","start":2309703},{"end":2331152,"filename":"/share/pkgs/scheme-lib/scheme/private/compiled/namespace_rkt.zo","start":2320143},{"end":2342147,"filename":"/share/pkgs/scheme-lib/scheme/private/provider/compiled/lang_rkt.zo","start":2331152},{"end":2352616,"filename":"/share/pkgs/scheme-lib/scheme/private/provider/lang/compiled/reader_rkt.zo","start":2342147},{"end":2363072,"filename":"/share/pkgs/scheme-lib/scheme/signature/lang/compiled/reader_rkt.zo","start":2352616},{"end":2402076,"filename":"/share/pkgs/scheme-lib/scheme/unit/compiled/lang_rkt.zo","start":2363072},{"end":2412522,"filename":"/share/pkgs/scheme-lib/scheme/unit/lang/compiled/reader_rkt.zo","start":2402076},{"end":2418195,"filename":"/share/pkgs/scheme-lib/scheme/unsafe/compiled/ops_rkt.zo","start":2412522},{"end":2418620,"filename":"/share/pkgs/testing-util-lib/info.rkt","start":2418195},{"end":2428300,"filename":"/share/pkgs/testing-util-lib/rackunit/compiled/log_rkt.zo","start":2418620},{"end":2428363,"filename":"/share/pkgs/testing-util-lib/rackunit/info.rkt","start":2428300},{"end":2428824,"filename":"/share/pkgs/zo-lib/LICENSE","start":2428363},{"end":2446916,"filename":"/share/pkgs/zo-lib/compiler/compiled/faslable-correlated_rkt.zo","start":2428824},{"end":2563094,"filename":"/share/pkgs/zo-lib/compiler/compiled/zo-marshal_rkt.zo","start":2446916},{"end":2641031,"filename":"/share/pkgs/zo-lib/compiler/compiled/zo-parse_rkt.zo","start":2563094},{"end":2958043,"filename":"/share/pkgs/zo-lib/compiler/compiled/zo-structs_rkt.zo","start":2641031},{"end":2958106,"filename":"/share/pkgs/zo-lib/compiler/info.rkt","start":2958043},{"end":2970888,"filename":"/share/pkgs/zo-lib/compiler/private/compiled/opaque_rkt.zo","start":2958106},{"end":2971253,"filename":"/share/pkgs/zo-lib/info.rkt","start":2970888}],"package_uuid":"sha1-4e131d61f65540b8923afb731e07bf82c7801483","remote_package_size":2971253});
})();

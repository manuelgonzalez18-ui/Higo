import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('Android update refreshes the WebView resource cache once per installed version before loading the bridge', () => {
    const source = read('android/app/src/main/java/com/higoapp/ve/MainActivity.java');
    const load = source.slice(source.indexOf('protected void load()'), source.indexOf('public void onCreate('));
    assert.match(load, /getLongVersionCode\(\)/);
    assert.match(load, /getLong\("last_initialized_version", -1L\) != version/);
    assert.match(load, /findViewById\(com\.getcapacitor\.android\.R\.id\.webview\)/);
    assert.ok(load.indexOf('webView.clearCache(true)') >= 0);
    assert.ok(load.indexOf('webView.clearCache(true)') < load.indexOf('prefs.edit().putLong'));
    assert.ok(load.indexOf('prefs.edit().putLong') < load.indexOf('super.load()'));
    assert.doesNotMatch(load, /deleteAllData\(|removeAllCookies\(|clearApplicationUserData\(|deleteDatabase\(/);
});

test('Android release uses content-hashed entry and assets without changing normal web asset names', () => {
    const vite = read('vite.config.js');
    assert.ok(vite.includes("const androidRelease = booleanFlag(env.VITE_ANDROID_RELEASE) === 'true'"));
    assert.ok(vite.includes("entryFileNames: androidRelease ? 'assets/[name]-[hash].js' : 'assets/[name].js'"));
    assert.ok(vite.includes("if (androidRelease) return 'assets/[name]-[hash][extname]'"));
    const workflow = read('.github/workflows/build-higo-1.5.38-aab.yml');
    assert.ok(workflow.includes("VITE_ANDROID_RELEASE: 'true'"));
    assert.ok(workflow.includes("VITE_DRIVER_NAVIGATION_PREVIEW: 'true'"));
    assert.ok(workflow.includes("VITE_MAP_ENGINE: 'google'"));
    assert.ok(workflow.includes('Missing hashed Android entry'));
    assert.ok(workflow.includes('Navigation feature not enabled'));
    assert.ok(workflow.includes("('carro', 'moto', 'camioneta')"));
});

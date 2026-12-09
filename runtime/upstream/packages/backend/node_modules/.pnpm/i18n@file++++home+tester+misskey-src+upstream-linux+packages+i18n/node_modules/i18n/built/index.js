import * as fs from "node:fs";
import { load as loadYaml } from "js-yaml";
import { languages, primaries } from "./const.js";
function merge(...args) {
  return args.reduce((a, c) => ({
    ...a,
    ...c,
    ...Object.entries(a).filter(([k]) => c && typeof c[k] === "object").reduce((acc, [k, v]) => {
      acc[k] = merge(v, c[k]);
      return acc;
    }, {})
  }), {});
}
function clean(text) {
  return text.replace(new RegExp(String.fromCodePoint(8), "g"), "");
}
function removeEmpty(obj) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === "") {
      delete obj[k];
    } else if (typeof v === "object") {
      removeEmpty(v);
    }
  }
  return obj;
}
function build() {
  const metaUrl = import.meta.url;
  const locales2 = languages.reduce((a, lang) => {
    a[lang] = loadYaml(clean(fs.readFileSync(new URL(`./locales/${lang}.yml`, metaUrl), "utf-8"))) ?? {};
    return a;
  }, {});
  removeEmpty(locales2);
  return Object.entries(locales2).reduce((a, [k, v]) => {
    const lang = k.split("-")[0];
    const key = k;
    switch (key) {
      case "ja-JP":
        a[key] = v;
        break;
      case "ja-KS":
      case "en-US":
        a[key] = merge(locales2["ja-JP"], v);
        break;
      default: {
        const primaryLang = lang;
        const primaryKey = lang in primaries ? `${lang}-${primaries[primaryLang]}` : void 0;
        a[key] = merge(
          locales2["ja-JP"],
          locales2["en-US"],
          primaryKey ? locales2[primaryKey] : {},
          v
        );
        break;
      }
    }
    return a;
  }, {});
}
const locales = build();
async function writeFrontendLocalesJson(destDir, version) {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  await mkdir(destDir, { recursive: true });
  const builtLocales = build();
  const v = { "_version_": version };
  for (const [lang, locale] of Object.entries(builtLocales)) {
    await writeFile(
      resolve(destDir, `${lang}.${version}.json`),
      JSON.stringify({ ...locale, ...v }),
      "utf-8"
    );
  }
}
var index_default = locales;
export {
  build,
  index_default as default,
  languages,
  locales,
  writeFrontendLocalesJson
};
//# sourceMappingURL=index.js.map

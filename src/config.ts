/** `wiki.json`. */
export type Config = {
  readonly api?: readonly ApiSource[];
  readonly ignore?: readonly string[];
  readonly internal?: readonly string[];
  readonly external?: Readonly<Record<string, readonly string[]>>;
  readonly examples?: Examples;
};

export type ApiSource =
  | { readonly qml: string }
  | { readonly script: string }
  | { readonly exports: string }
  | { readonly command: readonly string[]; readonly name: string }
  | { readonly inventory: readonly string[] };

export type Examples = {
  readonly header?: string;
  readonly folders?: Readonly<Record<string, string>>;
  readonly values?: Readonly<Record<string, string>>;
  readonly standIns?: string;
  readonly unchecked?: readonly string[];
};

const isText = (value: unknown) => typeof value === "string";
const isTexts = (value: unknown) => Array.isArray(value) && value.every(isText);
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);
const isMapOf = (check: (value: unknown) => boolean) => (value: unknown) => isObject(value) && Object.values(value).every(check);

type Checks = Readonly<Record<string, (value: unknown) => boolean>>;

const SOURCES: readonly Checks[] = [{ qml: isText }, { script: isText }, { exports: isText }, { command: isTexts, name: isText }, { inventory: isTexts }];
const EXAMPLES: Checks = { header: isText, folders: isMapOf(isText), values: isMapOf(isText), standIns: isText, unchecked: isTexts };
const CONFIG: Checks = { api: Array.isArray, ignore: isTexts, internal: isTexts, external: isMapOf(isTexts), examples: isObject };

const checkKeys = (value: Readonly<Record<string, unknown>>, checks: Checks, place: string) => {
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(checks, key)) throw new Error(`wiki.json has the unknown key ${place}${key}. It can have ${Object.keys(checks).map((name) => `${place}${name}`).join(", ")}.`);
    if (!checks[key]?.(item)) throw new Error(`wiki.json has a wrong value for ${place}${key}`);
  }
};

export const readConfig = (text: string): Config => {
  const config: unknown = JSON.parse(text);

  if (!isObject(config)) throw new Error("wiki.json is not an object");
  checkKeys(config, CONFIG, "");
  if (isObject(config.examples)) checkKeys(config.examples, EXAMPLES, "examples.");
  for (const source of (config.api ?? []) as readonly unknown[]) {
    const isKnown = isObject(source) && SOURCES.some((checks) => Object.keys(checks).length === Object.keys(source).length && Object.entries(checks).every(([key, check]) => check(source[key])));

    if (!isKnown) throw new Error(`wiki.json has an entry in api that is not right: ${JSON.stringify(source)}. An entry has ${SOURCES.map((checks) => Object.keys(checks).join(" and ")).join(", or ")}.`);
  }

  return config as Config;
};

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

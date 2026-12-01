// Ambient declaration for isomorphic `typeof process !== 'undefined'` guards in `@barocss/cad-model`.
declare const process: { readonly env?: Readonly<Record<string, string | undefined>> } | undefined;

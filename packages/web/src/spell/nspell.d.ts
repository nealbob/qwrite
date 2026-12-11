declare module 'nspell' {
  export interface NSpell {
    correct(word: string): boolean;
    suggest(word: string): string[];
    add(word: string, model?: string): NSpell;
    remove(word: string): NSpell;
  }
  function nspell(aff: string, dic: string): NSpell;
  export default nspell;
}
declare module 'qw-dict/*' {
  const url: string;
  export default url;
}

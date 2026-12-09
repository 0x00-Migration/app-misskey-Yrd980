declare const kParameters: unique symbol;
export type ParameterizedString<T extends string = string> = string & {
    [kParameters]: T;
};
export interface ILocale {
    [_: string]: string | ParameterizedString | ILocale;
}
export {};

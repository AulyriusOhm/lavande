import { greeting } from "./greeting";
import type { Contribution } from "./sdk";
import { umbra } from "./umbra";

export const panels: Contribution[] = [
  umbra,
  ...(import.meta.env.DEV ? [greeting] : []),
];

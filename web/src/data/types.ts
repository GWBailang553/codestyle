export interface ProvinceMeta {
  code: string;
  name: string;
  authorCount: number;
  sources: number;
}

export const NATIONAL_CODE = "NATIONAL" as const;
export const PROVINCE_PLACEHOLDER = "" as const;

export interface NationalMeta {
  code: typeof NATIONAL_CODE;
  name: string;
  authorCount: number;
  sources: number;
}

export interface DatasetMeta {
  id: string;
  label: string;
  extractor: string;
  provinces: ProvinceMeta[];
}

export interface AuthorMeta {
  id: string;
  province?: string;
  name: string | null;
  school: string | null;
  oierdbId: string | null;
  oierdbLink: string | null;
  score: number | null;
  tasks: string[];
  sourceCount: number;
}

export interface DatasetManifest {
  dataset: string;
  label: string;
  version: string;
  extractor: string;
  sourceCapBytes: number;
  authors: number;
  sources: number;
  matchedAuthors: number;
  provinces: ProvinceMeta[];
  national: NationalMeta;
  roster: {
    matched: number;
    unmatched: number;
    files: string[];
  };
}

export interface SourceFile {
  task: string;
  source: string;
  path: string;
  code: string;
}

export interface AuthorSourceBundle {
  dataset: string;
  province: string;
  author: string;
  files: SourceFile[];
}

export interface ProvinceMeta {
  code: string;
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

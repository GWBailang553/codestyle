import {
  NATIONAL_CODE,
  PROVINCE_PLACEHOLDER,
  type AuthorMeta,
  type DatasetManifest,
  type ProvinceMeta,
} from "../data/types";

export interface ProvinceOption {
  value: string;
  label: string;
  disabled: boolean;
}

export function initialProvince(): string {
  return PROVINCE_PLACEHOLDER;
}

export function canLoadProvince(province: string): boolean {
  return province !== PROVINCE_PLACEHOLDER;
}

export function canSubmitMatch(province: string): boolean {
  return canLoadProvince(province);
}

export function provinceOptions(manifest: DatasetManifest): ProvinceOption[] {
  return [
    { value: PROVINCE_PLACEHOLDER, label: "请选择省份", disabled: false },
    {
      value: NATIONAL_CODE,
      label: `全国 · ${manifest.national.authorCount.toLocaleString()} 位作者`,
      disabled: false,
    },
    ...manifest.provinces.map((province: ProvinceMeta) => ({
      value: province.code,
      label: `${province.name} · ${province.authorCount} 位作者`,
      disabled: false,
    })),
  ];
}

export function sourceProvince(
  selectedProvince: string,
  meta: Record<string, AuthorMeta>,
  author: string,
): string | null {
  if (selectedProvince !== NATIONAL_CODE) {
    return selectedProvince || null;
  }
  return meta[author]?.province ?? null;
}

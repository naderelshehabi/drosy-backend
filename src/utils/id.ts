import { nanoid } from 'nanoid';

export type IdPrefix =
  | 'usr_'
  | 'ses_'
  | 'dev_'
  | 'ide_'
  | 'cfg_'
  | 'sub_'
  | 'evt_'
  | 'key_'
  | 'aud_';

export function generateId(prefix: IdPrefix): string {
  return `${prefix}${nanoid()}`;
}
import type { SiteZoneId } from '../../types';
export type View = 'front'|'rear';
// Normalized prototype coordinates, mirrored about the centre. 'other' has no anatomical equivalent.
export const masks: Partial<Record<SiteZoneId,{d:string;view?:View}>> = {
  'upper-arms':{d:'M30 65Q43 69 42 90L47 111Q44 115 38 114Q33 106 30 98L27 88Q26 73 30 65Z'},
  elbows:{d:'M38 115Q44 116 47 112L50 120L40 124Z',view:'front'},
  forearms:{d:'M51 121Q54 124 55 134L63 161L56 164Q53 157 47 147Q42 137 40 125Z'},
  hands:{d:'M56 165L63 162Q70 168 70 176L69 186Q67 192 64 193Q61 194 59 189L59 177L56 181Q52 182 54 175Z'},
  neck:{d:'M0 54L9 50L10 56L14 60L0 67Z'},
  groin:{d:'M0 148L17 153L0 167Z',view:'front'},
  glutes:{d:'M0 143Q17 143 28 149L31 167Q16 178 0 167Z',view:'rear'},
  thighs:{d:'M32 175Q34 190 27 220Q18 216 7 219Q2 196 2 175Z'},
  legs:{d:'M7 221Q18 218 27 222L26 236C32 258 26 270 23 290L23 299L11 299Q10 279 7 261Q5 249 8 235Z'},
  feet:{d:'M11 301L23 301L23 304L30 319Q31 325 17 324L10 323Q7 320 10 309Z'}
};

/**
 * The numbers Agoda and Trip.com use for a city in their hotel searches, by Gadaboo city code. Neither site's search
 * takes a city's name (Agoda sends such a link to its home page; Trip.com finds no hotels), so a link there needs
 * the site's own number. A city without one simply gets no link to that site.
 *
 * Read on 2026-12-05 from pages the sites publish for the purpose:
 * - Agoda: its sitemap lists a page per city (/city/tokyo-jp.html); each page's own search link carries the number.
 *   Matched to Gadaboo's cities by name and country, one page each.
 * - Trip.com: its city pages (/hotels/tokyo-hotels-list-228/) carry the number in their address, and each links to
 *   about twenty major cities. Only those are here; its other cities' numbers are not published anywhere readable.
 */
export const HOTEL_SITE_CITY: Readonly<Record<string, { agoda?: number; tripcom?: number }>> = {
  TYO: { agoda: 5085, tripcom: 228 }, // Tokyo
  OSA: { agoda: 9590, tripcom: 219 }, // Osaka
  UKY: { agoda: 1784 }, // Kyoto
  HIJ: { agoda: 10554 }, // Hiroshima
  SPK: { agoda: 3435 }, // Sapporo
  FUK: { agoda: 16527 }, // Fukuoka
  SEL: { agoda: 14690, tripcom: 274 }, // Seoul
  PUS: { agoda: 17172 }, // Busan
  BJS: { agoda: 1569, tripcom: 1 }, // Beijing
  SIA: { agoda: 15947, tripcom: 10 }, // Xi'an
  CKG: { agoda: 10084, tripcom: 4 }, // Chongqing
  CTU: { agoda: 4729, tripcom: 28 }, // Chengdu
  CAN: { agoda: 10112, tripcom: 32 }, // Guangzhou
  SZX: { agoda: 12333, tripcom: 30 }, // Shenzhen
  SHA: { agoda: 3987, tripcom: 2 }, // Shanghai
  KWL: { agoda: 15591 }, // Guilin
  DYG: { agoda: 79797, tripcom: 27 }, // Zhangjiajie
  HGH: { agoda: 14892, tripcom: 17 }, // Hangzhou
  HKG: { agoda: 16808, tripcom: 58 }, // Hong Kong
  MFM: { agoda: 21397 }, // Macau
  TPE: { agoda: 4951 }, // Taipei
  HAN: { agoda: 2758, tripcom: 286 }, // Hanoi
  DAD: { agoda: 16440 }, // Da Nang
  SGN: { agoda: 13170, tripcom: 301 }, // Ho Chi Minh City
  BKK: { agoda: 9395, tripcom: 359 }, // Bangkok
  CNX: { agoda: 7401 }, // Chiang Mai
  HKT: { agoda: 16056 }, // Phuket
  REP: { agoda: 16917 }, // Siem Reap
  PNH: { agoda: 4816 }, // Phnom Penh
  LPQ: { agoda: 16919 }, // Luang Prabang
  VTE: { agoda: 10871 }, // Vientiane
  KUL: { agoda: 14524, tripcom: 315 }, // Kuala Lumpur
  SIN: { agoda: 4064, tripcom: 73 }, // Singapore
  MNL: { agoda: 1622, tripcom: 364 }, // Manila
  DPS: { agoda: 17193, tripcom: 723 }, // Bali
  LBJ: { agoda: 669526 }, // Labuan Bajo
  KOM: { agoda: 734849 }, // Komodo
  JKT: { agoda: 8691 }, // Jakarta
  JOG: { agoda: 14018 }, // Yogyakarta
  NGO: { agoda: 13740 }, // Nagoya
  KMQ: { agoda: 18826 }, // Kanazawa
  OKA: { agoda: 717899 }, // Naha (Okinawa)
  KOJ: { agoda: 6263 }, // Kagoshima
  NGS: { agoda: 193 }, // Nagasaki
  SDJ: { agoda: 10345 }, // Sendai
  HKD: { agoda: 88743 }, // Hakodate
  TAK: { agoda: 88749 }, // Takamatsu
  MYJ: { agoda: 18809 }, // Matsuyama
  CJU: { agoda: 16901 }, // Jeju
  TAE: { agoda: 17232 }, // Daegu
  KWJ: { agoda: 265449 }, // Gwangju
  CSX: { agoda: 79709 }, // Changsha
  WUH: { agoda: 5818 }, // Wuhan
  NKG: { agoda: 7875 }, // Nanjing
  KMG: { agoda: 5445 }, // Kunming
  LJG: { agoda: 79756 }, // Lijiang
  DLU: { agoda: 79714, tripcom: 36 }, // Dali
  HRB: { agoda: 2772 }, // Harbin
  TAO: { agoda: 12411 }, // Qingdao
  XMN: { agoda: 4191 }, // Xiamen
  LXA: { agoda: 10509 }, // Lhasa
  URC: { agoda: 15899 }, // Urumqi
  DNH: { agoda: 79856 }, // Dunhuang
  TSN: { agoda: 13259 }, // Tianjin
  SYX: { agoda: 14544 }, // Sanya
  TXN: { agoda: 21664 }, // Huangshan
  YZY: { agoda: 20018 }, // Zhangye
  KHH: { agoda: 756 }, // Kaohsiung
  RMQ: { agoda: 12080 }, // Taichung
  HUN: { agoda: 23127 }, // Hualien
  TNN: { agoda: 18347 }, // Tainan
  HUI: { agoda: 3738 }, // Hue
  PQC: { agoda: 17188 }, // Phu Quoc
  CXR: { agoda: 2679 }, // Nha Trang
  DLI: { agoda: 15932 }, // Da Lat
  KBV: { agoda: 14865 }, // Krabi
  USM: { agoda: 17198 }, // Koh Samui
  CEI: { agoda: 4234 }, // Chiang Rai
  HDY: { agoda: 9312 }, // Hat Yai
  KOS: { agoda: 17331 }, // Sihanoukville
  PKZ: { agoda: 21265 }, // Pakse
  PEN: { agoda: 16087 }, // Penang (George Town)
  LGK: { agoda: 16928 }, // Langkawi
  BKI: { agoda: 5070 }, // Kota Kinabalu
  KCH: { agoda: 14523 }, // Kuching
  MKZ: { agoda: 15121 }, // Malacca
  IPH: { agoda: 15523 }, // Ipoh
  CEB: { agoda: 4001 }, // Cebu
  MPH: { agoda: 15903 }, // Boracay
  TAG: { agoda: 16429 }, // Bohol (Tagbilaran)
  IAO: { agoda: 18041 }, // Siargao (General Luna)
  LOP: { agoda: 16842 }, // Lombok (Mataram)
  SUB: { agoda: 10779 }, // Surabaya
  MLG: { agoda: 5414 }, // Malang
  UPG: { agoda: 23732 }, // Makassar
  SOQ: { agoda: 390120 }, // Sorong (Raja Ampat)
  KNO: { agoda: 21284 }, // Medan
  BDO: { agoda: 18943 }, // Bandung
  BWN: { agoda: 6691 }, // Bandar Seri Begawan
  ULN: { agoda: 79630 }, // Ulaanbaatar
  CMB: { agoda: 7835 }, // Colombo
  KTM: { agoda: 2487 }, // Kathmandu
  MLE: { agoda: 513550 }, // Male
};

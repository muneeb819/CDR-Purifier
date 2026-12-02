// NANP area code -> state/province lookup.
type Entry = { code: string; name: string; country: "US" | "CA" | "TF" };

const GROUPS: Record<string, { name: string; country: "US" | "CA" | "TF"; codes: string }> = {
  AL: { name: "Alabama", country: "US", codes: "205 251 256 334 659 938" },
  AK: { name: "Alaska", country: "US", codes: "907" },
  AZ: { name: "Arizona", country: "US", codes: "480 520 602 623 928" },
  AR: { name: "Arkansas", country: "US", codes: "479 501 870" },
  CA: {
    name: "California",
    country: "US",
    codes:
      "209 213 279 310 323 341 350 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 747 760 805 818 820 831 840 858 909 916 925 949 951",
  },
  CO: { name: "Colorado", country: "US", codes: "303 719 720 970 983" },
  CT: { name: "Connecticut", country: "US", codes: "203 475 860 959" },
  DE: { name: "Delaware", country: "US", codes: "302" },
  DC: { name: "District of Columbia", country: "US", codes: "202 771" },
  FL: {
    name: "Florida",
    country: "US",
    codes: "239 305 321 324 352 386 407 448 561 689 727 754 772 786 813 850 863 904 941 954",
  },
  GA: { name: "Georgia", country: "US", codes: "229 404 470 478 678 706 762 770 912 943" },
  HI: { name: "Hawaii", country: "US", codes: "808" },
  ID: { name: "Idaho", country: "US", codes: "208 986" },
  IL: { name: "Illinois", country: "US", codes: "217 224 309 312 331 447 618 630 708 773 779 815 847 872" },
  IN: { name: "Indiana", country: "US", codes: "219 260 317 463 574 765 812 930" },
  IA: { name: "Iowa", country: "US", codes: "319 515 563 641 712" },
  KS: { name: "Kansas", country: "US", codes: "316 620 785 913" },
  KY: { name: "Kentucky", country: "US", codes: "270 364 502 606 859" },
  LA: { name: "Louisiana", country: "US", codes: "225 318 337 504 985" },
  ME: { name: "Maine", country: "US", codes: "207" },
  MD: { name: "Maryland", country: "US", codes: "240 301 410 443 667" },
  MA: { name: "Massachusetts", country: "US", codes: "339 351 413 508 617 774 781 857 978" },
  MI: { name: "Michigan", country: "US", codes: "231 248 269 313 517 586 616 679 734 810 906 947 989" },
  MN: { name: "Minnesota", country: "US", codes: "218 320 507 612 651 763 952" },
  MS: { name: "Mississippi", country: "US", codes: "228 601 662 769" },
  MO: { name: "Missouri", country: "US", codes: "314 417 557 573 636 660 816" },
  MT: { name: "Montana", country: "US", codes: "406" },
  NE: { name: "Nebraska", country: "US", codes: "308 402 531" },
  NV: { name: "Nevada", country: "US", codes: "702 725 775" },
  NH: { name: "New Hampshire", country: "US", codes: "603" },
  NJ: { name: "New Jersey", country: "US", codes: "201 551 609 640 732 848 856 862 908 973" },
  NM: { name: "New Mexico", country: "US", codes: "505 575" },
  NY: {
    name: "New York",
    country: "US",
    codes: "212 315 332 347 516 518 585 607 631 646 680 716 718 838 845 914 917 929 934",
  },
  NC: { name: "North Carolina", country: "US", codes: "252 336 704 743 828 910 919 980 984" },
  ND: { name: "North Dakota", country: "US", codes: "701" },
  OH: { name: "Ohio", country: "US", codes: "216 220 234 326 330 380 419 440 513 567 614 740 937" },
  OK: { name: "Oklahoma", country: "US", codes: "405 539 572 580 918" },
  OR: { name: "Oregon", country: "US", codes: "458 503 541 971" },
  PA: { name: "Pennsylvania", country: "US", codes: "215 223 267 272 412 445 484 570 610 717 724 814 835 878" },
  RI: { name: "Rhode Island", country: "US", codes: "401" },
  SC: { name: "South Carolina", country: "US", codes: "803 839 843 854 864" },
  SD: { name: "South Dakota", country: "US", codes: "605" },
  TN: { name: "Tennessee", country: "US", codes: "423 615 629 731 865 901 931" },
  TX: {
    name: "Texas",
    country: "US",
    codes:
      "210 214 254 281 325 346 361 409 430 432 469 512 682 713 726 737 806 817 830 832 903 915 936 940 956 972 979",
  },
  UT: { name: "Utah", country: "US", codes: "385 435 801" },
  VT: { name: "Vermont", country: "US", codes: "802" },
  VA: { name: "Virginia", country: "US", codes: "276 434 540 571 703 757 804 948" },
  WA: { name: "Washington", country: "US", codes: "206 253 360 425 509 564" },
  WV: { name: "West Virginia", country: "US", codes: "304 681" },
  WI: { name: "Wisconsin", country: "US", codes: "262 414 534 608 715 920" },
  WY: { name: "Wyoming", country: "US", codes: "307" },
  PR: { name: "Puerto Rico", country: "US", codes: "787 939" },
  VI: { name: "US Virgin Islands", country: "US", codes: "340" },
  GU: { name: "Guam", country: "US", codes: "671" },
  AS: { name: "American Samoa", country: "US", codes: "684" },
  MP: { name: "Northern Mariana Islands", country: "US", codes: "670" },
  AB: { name: "Alberta", country: "CA", codes: "403 587 780 825" },
  BC: { name: "British Columbia", country: "CA", codes: "236 250 604 672 778" },
  MB: { name: "Manitoba", country: "CA", codes: "204 431" },
  NB: { name: "New Brunswick", country: "CA", codes: "506" },
  NL: { name: "Newfoundland and Labrador", country: "CA", codes: "709" },
  NS: { name: "Nova Scotia / PEI", country: "CA", codes: "782 902" },
  ON: { name: "Ontario", country: "CA", codes: "226 249 289 343 365 416 437 519 548 613 647 705 807 905" },
  QC: { name: "Quebec", country: "CA", codes: "367 418 438 450 514 579 581 819 873" },
  SK: { name: "Saskatchewan", country: "CA", codes: "306 639" },
  YT: { name: "Yukon / NWT / Nunavut", country: "CA", codes: "867" },
  TF: { name: "Toll-Free", country: "TF", codes: "800 833 844 855 866 877 888" },
};

export const AREA_CODES: Map<string, Entry & { stateCode: string }> = new Map();
for (const [sc, g] of Object.entries(GROUPS)) {
  for (const c of g.codes.split(" ")) {
    AREA_CODES.set(c, { code: c, name: g.name, country: g.country, stateCode: sc });
  }
}

export function lookupAreaCode(ac: string | null | undefined) {
  if (!ac) return null;
  return AREA_CODES.get(ac) ?? null;
}

export const CHOICE_KEY = "bb_performance";
/** "1" after this device was measured as slow. Only the automatic choice uses it. */
export const SLOW_KEY = "bb_performance_slow";

/** For the script in the head of the page: the mode must be there before the first picture. */
export const PERFORMANCE_BOOT = `var pm=l.getItem("${CHOICE_KEY}")||"auto";if(pm==="on"||(pm==="auto"&&l.getItem("${SLOW_KEY}")==="1"))root.setAttribute("data-performance","light");`;

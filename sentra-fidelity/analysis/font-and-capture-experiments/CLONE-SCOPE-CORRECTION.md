# E7r: repair a violated hard constraint, before operator held-out unblinding

The original E7 trial is invalid for the task's “do not substitute the system font” constraint: its late strong aliases changed actual CSS system-ui from Noto Sans to Arimo despite an fc-match check that appeared to preserve it. Keep its raw results, but do not infer the valid clone-only effect from those results.

E7r scopes aliases to the originally requested named family before generic fallback expansion. Fontconfig scan aliases give the three clone families private lookup names, preventing global Arial/generic fallback rules from selecting them. Original font files remain unchanged in the same image. Aliases cover Helvetica/Times/Courier and the corresponding Times New Roman/Courier New names; system-ui is not a replacement target.

The unscored browser mechanism check at 19px verifies Noto Sans remains actual system-ui, while named families resolve to Arimo/Tinos/Cousine. This correction is accepted regardless of whether its scores improve. It changes no corpus, font assets, threshold, hinting or keyboard setting. It is evaluated against the unchanged genuine references with parent E6. Original decisions and sealed automatic held-out outputs are retained; no held-out result was viewed or used to choose this correction.

The supplemental Mac identity trial uses E7r's valid font activation. Pure-CDP E8 and earlier worker supplements stay failed. E8f's last identity extension adds browser-root Fetch interception; no font or capture cutoff tuning follows.

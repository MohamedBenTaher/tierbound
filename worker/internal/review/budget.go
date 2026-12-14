package review

import "strings"

// minPartialChars is the least budget worth spending on part of a file that
// has no whole hunk that fits: below it the file is skipped, not cut to a stub.
const minPartialChars = 1000

// partialMark follows a file whose diff was cut, so the model does not take
// what it was shown for the whole change.
const partialMark = "[partial diff: the rest of this file's changes were not sent]"

// shown is one file as the model sees it: possibly only some of its hunks.
type shown struct {
	File
	Partial bool
}

// plan decides what the model is shown. A diff within the budget is sent as
// is, in order. A larger one is ranked (source first, then tests, config,
// and docs, fixtures, generated and vendored files last). Tier by tier, the
// files that fit what is left are sent whole; then those that do not are cut
// at hunk boundaries, or skipped if not even one hunk fits. Grounding reads
// the same plan, so a finding may only cite a RIGHT-side line that was
// actually sent.
func (in Input) plan() ([]shown, Coverage) {
	var cov Coverage
	files := make([]File, 0, len(in.Files))
	for _, f := range in.Files {
		if f.Patch == "" {
			cov.NoPatch++
			continue
		}
		files = append(files, f)
		cov.CharsTotal += len(f.Patch)
	}
	cov.Total = len(files)
	if cov.CharsTotal > maxPatchChars {
		files = rankFiles(files)
	}
	parts := allocate(files)
	var out []shown
	for i, f := range files {
		patch := parts[i]
		cov.add(tierOf(f) != tierLow, len(f.Patch), len(patch))
		switch {
		case patch == "":
			cov.Skipped = append(cov.Skipped, f.Path)
			continue
		case len(patch) == len(f.Patch):
			cov.Whole++
		default:
			cov.Truncated = append(cov.Truncated, f.Path)
		}
		out = append(out, shown{File: File{Path: f.Path, Patch: patch}, Partial: len(patch) < len(f.Patch)})
	}
	cov.finish()
	return out, cov
}

// allocate returns the part of each file's patch to send ("" for none). Within
// a tier the whole files that fit go first, so one big file cannot starve the
// small files after it; a higher tier is always served before a lower one.
func allocate(files []File) []string {
	parts := make([]string, len(files))
	tiers := make([]int, len(files))
	for i, f := range files {
		tiers[i] = tierOf(f)
	}
	budget := maxPatchChars
	for tier := tierSource; tier <= tierLow; tier++ {
		var rest []int
		for i, f := range files {
			if tiers[i] != tier {
				continue
			}
			if len(f.Patch) <= budget {
				parts[i] = f.Patch
				budget -= len(f.Patch)
				continue
			}
			rest = append(rest, i)
		}
		for _, i := range rest {
			parts[i] = cut(files[i].Patch, budget)
			budget -= len(parts[i])
		}
	}
	return parts
}

// cut returns the whole hunks of patch that fit budget, or the leading lines
// of its first hunk if none does and the budget is worth spending; "" if nothing.
func cut(patch string, budget int) string {
	hunks := splitHunks(patch)
	var kept []string
	used := 0
	for _, h := range hunks {
		cost := len(h)
		if len(kept) > 0 {
			cost++
		}
		if used+cost <= budget {
			kept = append(kept, h)
			used += cost
		}
	}
	if len(kept) == 0 && budget >= minPartialChars {
		return cutLines(hunks[0], budget)
	}
	return strings.Join(kept, "\n")
}

// splitHunks cuts a patch at its "@@" headers. Text before the first header
// stays with the first hunk.
func splitHunks(patch string) []string {
	var hunks []string
	var cur []string
	for _, l := range strings.Split(patch, "\n") {
		if strings.HasPrefix(l, "@@") && len(cur) > 0 && strings.HasPrefix(cur[0], "@@") {
			hunks = append(hunks, strings.Join(cur, "\n"))
			cur = nil
		}
		cur = append(cur, l)
	}
	return append(hunks, strings.Join(cur, "\n"))
}

// cutLines keeps the leading lines of one oversized hunk (a new file is a
// single hunk). The kept lines are a prefix, so their line numbers stay right.
// It returns "" if no line beyond the header fits.
func cutLines(hunk string, budget int) string {
	lines := strings.Split(hunk, "\n")
	used := 0
	n := 0
	for _, l := range lines {
		if used+len(l)+1 > budget {
			break
		}
		used += len(l) + 1
		n++
	}
	if n < 2 {
		return ""
	}
	return strings.Join(lines[:n], "\n")
}

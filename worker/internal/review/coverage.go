package review

import (
	"fmt"
	"strings"
)

// maxListed bounds how many paths a note or stat names.
const maxListed = 10

// partialShare is the share of the code (everything but docs, fixtures,
// generated and vendored files) that must have been sent for a review to count
// as covering the change. Below it, a "0 findings" review is not clean.
const partialShare = 0.5

// Coverage says how much of the diff the model was shown.
type Coverage struct {
	Total      int      // changed files that have a patch
	Whole      int      // sent in full
	Truncated  []string // sent in part, cut at hunk boundaries
	Skipped    []string // not sent
	NoPatch    int      // no patch from GitHub (binary, or too large for it)
	CharsTotal int      // patch characters, all files
	CharsSent  int

	basis     int // patch characters of the files a reviewer must see
	basisSent int
}

func (c *Coverage) add(code bool, total, sent int) {
	c.CharsSent += sent
	if code {
		c.basis += total
		c.basisSent += sent
	}
}

// finish falls back to all files when the change has nothing but docs and
// the like, so a docs-only PR is judged on its docs.
func (c *Coverage) finish() {
	if c.basis == 0 {
		c.basis, c.basisSent = c.CharsTotal, c.CharsSent
	}
}

// Complete reports whether every file with a patch was sent in full.
func (c Coverage) Complete() bool { return len(c.Truncated) == 0 && len(c.Skipped) == 0 }

// CharsSkipped is the patch text that was not sent.
func (c Coverage) CharsSkipped() int { return c.CharsTotal - c.CharsSent }

// Reviewed is the number of files the model saw at least in part.
func (c Coverage) Reviewed() int { return c.Whole + len(c.Truncated) }

// Partial reports whether more than half of the code was not sent. A review
// that found nothing then says so instead of reading as clean.
func (c Coverage) Partial() bool {
	return c.basis > 0 && float64(c.basis-c.basisSent) > partialShare*float64(c.basis)
}

// Note is the plain statement of what was not reviewed, for the review body.
// Empty when everything was sent.
func (c Coverage) Note() string {
	if c.Complete() {
		return ""
	}
	parts := []string{fmt.Sprintf("%d of %d changed files reviewed in full", c.Whole, c.Total)}
	if n := len(c.Truncated); n > 0 {
		parts = append(parts, fmt.Sprintf("%s reviewed in part", files(n)))
	}
	if n := len(c.Skipped); n > 0 {
		parts = append(parts, fmt.Sprintf("%s not reviewed", files(n)))
	}
	note := "Coverage: " + strings.Join(parts, ", ") + fmt.Sprintf(" (the diff sent to the model is limited to %d characters).", maxPatchChars)
	if len(c.Skipped) > 0 {
		note += " Not reviewed: " + List(c.Skipped) + "."
	}
	if len(c.Truncated) > 0 {
		note += " Reviewed in part: " + List(c.Truncated) + "."
	}
	return note
}

// List names up to maxListed paths and counts the rest.
func List(paths []string) string {
	if len(paths) <= maxListed {
		return strings.Join(paths, ", ")
	}
	return fmt.Sprintf("%s (and %d more)", strings.Join(paths[:maxListed], ", "), len(paths)-maxListed)
}

func files(n int) string {
	if n == 1 {
		return "1 file"
	}
	return fmt.Sprintf("%d files", n)
}

package review

import (
	"regexp"
	"slices"
	"strings"
)

// Review tiers, most important first. When a diff is larger than the budget
// the tiers decide what the model sees: a defect in source code matters more
// than one in a changelog. The ranking uses only the path and extension of a
// file (and a generated-file banner), never a project-specific layout, so it
// works for any codebase.
const (
	tierSource = iota // anything not listed below: code, scripts, SQL, build files
	tierTest          // test code
	tierConfig        // structured config and dotfiles
	tierLow           // docs, fixtures, evals, generated, lockfiles, vendored
)

var (
	// lowDirs hold files nobody reviews as code, whatever the extension.
	lowDirs = []string{
		"fixtures", "fixture", "__fixtures__", "testdata", "snapshots", "__snapshots__", "vendor", "vendored",
		"node_modules", "third_party", "bower_components", "dist", "generated", "__generated__", ".yarn", ".next", "pods",
	}
	// contentDirs mostly hold docs and data, but a package may share the name
	// (internal/evals/review.go), so a file with a code extension stays source.
	contentDirs = []string{"docs", "documentation", "evals", "eval", "golden", "goldens"}
	codeExts    = []string{
		".go", ".py", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".java", ".kt", ".kts", ".scala", ".rs", ".c", ".h",
		".cc", ".cpp", ".hpp", ".cs", ".rb", ".php", ".swift", ".m", ".sh", ".bash", ".sql", ".lua", ".ex", ".exs",
		".erl", ".hs", ".clj", ".dart", ".r", ".jl", ".pl", ".zig", ".nim", ".vue", ".svelte", ".tf", ".proto",
	}
	lowExts = []string{
		".md", ".mdx", ".rst", ".txt", ".adoc", ".lock", ".sum", ".snap", ".map", ".csv", ".tsv", ".jsonl", ".ndjson",
		".ipynb", ".svg", ".lockb", ".lockfile",
	}
	lowBases = []string{
		"package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "packages.lock.json",
		"license", "licence", "changelog", "copying", "notice", "authors", "contributors",
	}
	generatedMarks = []string{
		".pb.go", "_pb2.py", "_pb2_grpc.py", ".pb.cc", ".pb.h", ".generated.", ".gen.go", "_generated.go", ".g.dart",
		".designer.cs", ".min.js", ".min.css", ".bundle.js",
	}
	bannerMarks = []string{"DO NOT EDIT", "@generated", "Code generated"}

	testDirs    = []string{"test", "tests", "__tests__", "spec", "specs", "e2e", "cypress"}
	testBase    = regexp.MustCompile(`(^test_|^conftest\.|_tests?\.|\.(test|spec)\.|_spec\.|[a-z0-9]Tests?\.(java|kt|kts|scala|cs|swift|php|groovy)$)`)
	configExts  = []string{".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".properties", ".xml", ".env"}
	bannerLimit = 600 // bytes of patch scanned for a generated-file banner
)

// tierOf ranks one changed file.
func tierOf(f File) int {
	dirs, base := splitPath(f.Path)
	lower := strings.ToLower(base)
	switch {
	case isLow(dirs, lower, f.Patch):
		return tierLow
	case inDirs(dirs, testDirs) || testBase.MatchString(base):
		return tierTest
	case strings.HasPrefix(lower, ".") || hasExt(lower, configExts):
		return tierConfig
	}
	return tierSource
}

func splitPath(p string) (dirs []string, base string) {
	segs := strings.Split(p, "/")
	return segs[:len(segs)-1], segs[len(segs)-1]
}

func inDirs(dirs, names []string) bool {
	return slices.ContainsFunc(dirs, func(d string) bool { return slices.Contains(names, strings.ToLower(d)) })
}

func hasExt(lowerBase string, exts []string) bool {
	return slices.ContainsFunc(exts, func(e string) bool { return strings.HasSuffix(lowerBase, e) })
}

func isLow(dirs []string, lowerBase, patch string) bool {
	if inDirs(dirs, lowDirs) || inDirs(dirs, contentDirs) && !hasExt(lowerBase, codeExts) {
		return true
	}
	stem := lowerBase
	if i := strings.LastIndex(stem, "."); i > 0 {
		stem = stem[:i]
	}
	switch {
	case slices.Contains(lowBases, lowerBase) || slices.Contains(lowBases, stem):
		return true
	case hasExt(lowerBase, lowExts):
		return true
	case slices.ContainsFunc(generatedMarks, func(m string) bool { return strings.Contains(lowerBase, m) }):
		return true
	}
	head := patch[:min(len(patch), bannerLimit)]
	return slices.ContainsFunc(bannerMarks, func(m string) bool { return strings.Contains(head, m) })
}

// rankFiles orders files by tier, keeping the given order within a tier.
func rankFiles(files []File) []File {
	out := slices.Clone(files)
	tiers := make(map[string]int, len(out))
	for _, f := range out {
		tiers[f.Path] = tierOf(f)
	}
	slices.SortStableFunc(out, func(a, b File) int { return tiers[a.Path] - tiers[b.Path] })
	return out
}

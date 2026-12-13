package propose

import (
	"reflect"
	"testing"
)

func TestRunSubject(t *testing.T) {
	cases := []struct {
		name   string
		number int
		title  string
		author string
		want   map[string]any
	}{
		{"no number records nothing", 0, "t", "a", nil},
		{"number only", 7, "", "", map[string]any{"number": 7}},
		{"title", 7, "fix it", "", map[string]any{"number": 7, "title": "fix it"}},
		{"title and author", 7, "fix it", "octocat", map[string]any{"number": 7, "title": "fix it", "author": "octocat"}},
	}
	for _, c := range cases {
		if got := runSubject(c.number, c.title, c.author); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: runSubject = %v, want %v", c.name, got, c.want)
		}
	}
}

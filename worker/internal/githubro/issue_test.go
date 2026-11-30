package githubro

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFetchIssueUsesSharedGet(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method != http.MethodGet:
			w.WriteHeader(http.StatusMethodNotAllowed)
		case r.URL.Path == "/repos/o/r/issues/6" &&
			r.Header.Get("Accept") == "application/vnd.github+json" &&
			r.Header.Get("Authorization") == "Bearer tok":
			_, _ = w.Write([]byte(`{"title":"bug","body":"steps","labels":[{"name":"bug"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	c := New("tok", srv.URL)
	ctx := context.Background()

	issue, err := c.FetchIssue(ctx, "o/r", 6)
	if err != nil || issue.Title != "bug" || issue.Body != "steps" || len(issue.Labels) != 1 || issue.Labels[0] != "bug" {
		t.Fatalf("issue: %+v %v", issue, err)
	}
	if _, err := c.FetchIssue(ctx, "o/r", 99); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing issue: %v, want ErrNotFound", err)
	}
	if _, err := c.FetchIssue(ctx, "not-a-repo", 6); err == nil {
		t.Fatal("bad repo accepted")
	}
}

// Golden generator: for each input file in ./in (pages/ and journal/), load it
// with the real katnotes store, Save it with a fixed clock, and copy the
// result to ./out. Also writes slugify cases.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/devinthemtn/katnotes/internal/notes"
)

func main() {
	in, out := os.Args[1], os.Args[2]
	tmp, _ := os.MkdirTemp("", "golden")
	defer os.RemoveAll(tmp)
	s := notes.New(tmp)
	loc := time.FixedZone("MST", -7*3600)
	time.Local = loc
	s.Now = func() time.Time { return time.Date(2026, 12, 3, 20, 15, 30, 0, loc) }
	s.Init()
	for _, kind := range []notes.Kind{notes.KindPage, notes.KindJournal} {
		entries, _ := os.ReadDir(filepath.Join(in, kind.Dir()))
		for _, e := range entries {
			data, _ := os.ReadFile(filepath.Join(in, kind.Dir(), e.Name()))
			p := filepath.Join(tmp, kind.Dir(), e.Name())
			os.WriteFile(p, data, 0o644)
			id := strings.TrimSuffix(e.Name(), ".md")
			n, err := s.Get(kind, id)
			if err != nil {
				fmt.Println("ERR", e.Name(), err)
				continue
			}
			meta := map[string]any{"title": n.Title, "tags": n.Tags, "problem": n.Problem, "pinned": n.Pinned()}
			if n.Problem == "" {
				if err := s.Save(n); err != nil {
					fmt.Println("ERR save", e.Name(), err)
				}
			}
			res, _ := os.ReadFile(p)
			os.MkdirAll(filepath.Join(out, kind.Dir()), 0o755)
			os.WriteFile(filepath.Join(out, kind.Dir(), e.Name()), res, 0o644)
			j, _ := json.MarshalIndent(meta, "", "  ")
			os.WriteFile(filepath.Join(out, kind.Dir(), id+".json"), j, 0o644)
		}
	}
	var slugs [][2]string
	for _, t := range []string{"Hello World", "  Café — crème brûlée!! ", "日本語 ノート", "---", "a/b\\c", "Über 2026: plan", "x__y", "Ω omega"} {
		slugs = append(slugs, [2]string{t, notes.Slugify(t)})
	}
	j, _ := json.MarshalIndent(slugs, "", "  ")
	os.WriteFile(filepath.Join(out, "slugs.json"), j, 0o644)
	// New notes.
	p, _ := s.Create(notes.KindPage, "My New Page", []string{"#Work", "ideas"}, "")
	j1, _ := os.ReadFile(p.Path)
	os.WriteFile(filepath.Join(out, "created-page.md"), j1, 0o644)
	jn, _, _ := s.Today()
	j2, _ := os.ReadFile(jn.Path)
	os.WriteFile(filepath.Join(out, "created-journal.md"), j2, 0o644)
}

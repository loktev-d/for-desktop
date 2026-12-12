package main

import "image"

// Keep the remaining pieces disjoint even when several windows overlap.
func subtract(parts []image.Rectangle, cover image.Rectangle) []image.Rectangle {
	var out []image.Rectangle
	for _, r := range parts {
		i := r.Intersect(cover)
		if i.Empty() {
			out = append(out, r)
			continue
		}
		for _, piece := range []image.Rectangle{
			image.Rect(r.Min.X, r.Min.Y, r.Max.X, i.Min.Y),
			image.Rect(r.Min.X, i.Max.Y, r.Max.X, r.Max.Y),
			image.Rect(r.Min.X, i.Min.Y, i.Min.X, i.Max.Y),
			image.Rect(i.Max.X, i.Min.Y, r.Max.X, i.Max.Y),
		} {
			if !piece.Empty() {
				out = append(out, piece)
			}
		}
	}
	return out
}

func fraction(player image.Rectangle, monitors, windows []image.Rectangle) float64 {
	if player.Empty() {
		return 0
	}
	var visible int
	for _, screen := range monitors {
		r := player.Intersect(screen)
		if r.Empty() {
			continue
		}
		parts := []image.Rectangle{r}
		for _, w := range windows {
			parts = subtract(parts, w)
			if len(parts) == 0 {
				break
			}
		}
		for _, p := range parts {
			visible += p.Dx() * p.Dy()
		}
	}
	return min(1, float64(visible)/float64(player.Dx()*player.Dy()))
}

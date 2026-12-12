package main

import (
	"image"
	"testing"
)

func TestFraction(t *testing.T) {
	screens := []image.Rectangle{image.Rect(-100, 0, 0, 100), image.Rect(0, 0, 100, 100)}
	game := screens[1]
	for _, test := range []struct {
		name   string
		player image.Rectangle
		covers []image.Rectangle
		want   float64
	}{
		{"second monitor", screens[0], []image.Rectangle{game}, 1},
		{"fullscreen", game, []image.Rectangle{game}, 0},
		{"overlapping windows", game, []image.Rectangle{image.Rect(0, 0, 50, 100), image.Rect(20, 0, 80, 100)}, .2},
		{"two monitors", image.Rect(-50, 0, 50, 100), []image.Rectangle{game}, .5},
		{"offscreen", image.Rect(90, 0, 190, 100), nil, .1},
		{"middle", game, []image.Rectangle{image.Rect(25, 25, 75, 75)}, .75},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := fraction(test.player, screens, test.covers); got != test.want {
				t.Fatalf("got %v, want %v", got, test.want)
			}
		})
	}
}

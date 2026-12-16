from math import pi

from shapes import Circle, Group, Rect, area


def test_rect():
    assert area(Rect(2, 3)) == 6


def test_group():
    assert area(Group((Circle(1), Rect(2, 3)))) == pi + 6

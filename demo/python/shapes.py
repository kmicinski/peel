"""Areas of shapes, by pattern matching on a small tree of dataclasses."""

from dataclasses import dataclass
from math import pi


@dataclass(frozen=True)
class Circle:
    radius: float


@dataclass(frozen=True)
class Rect:
    width: float
    height: float


@dataclass(frozen=True)
class Group:
    shapes: tuple


def area(shape) -> float:
    match shape:
        case Circle(radius):
            return pi * radius**2
        case Rect(width, height):
            return width * height
        case Group(shapes):
            return sum(area(s) for s in shapes)
    raise TypeError(f"not a shape: {shape!r}")


if __name__ == "__main__":
    picture = Group((Circle(1), Rect(2, 3)))
    print(f"area = {area(picture):.3f}")

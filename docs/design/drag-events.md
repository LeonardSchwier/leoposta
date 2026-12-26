# Drag and resize events

- Mouse only; touch keeps scrolling. The editor stays the keyboard way.
- Week and day: drag a timed event to another time or day (quarter hours),
  drag its lower edge to change the length. Month: drag an event to another day.
- A repeating event moves only the dragged date, after a question. The series
  is never moved by dragging.
- The save sends the event's etag: a change made elsewhere is not overwritten.

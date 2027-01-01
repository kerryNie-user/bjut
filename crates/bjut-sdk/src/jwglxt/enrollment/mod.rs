//! Read-only catalog and roster. Index and tab handles are scoped to the
//! authenticated reader that created them.
mod model;
mod portal;
pub use model::{
    Category, Enrolled, Filter, Meeting, OccupiedCourse, Roster, Section, Timetable, meetings,
};
pub use portal::{Access, Index, Tab};
const READ_DELAY: std::time::Duration = std::time::Duration::from_secs(5);

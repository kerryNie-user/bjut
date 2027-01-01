use super::*;
use std::collections::{HashMap, VecDeque};

const DAILY: &str = "/cdjy/cdjy_cxAtyycdSchedule.html";

// This cache belongs to a single authenticated catalog (one account, term and
// route, at most five minutes). Keep room IDs and masks, never booking text.
#[derive(Default)]
pub(super) struct Cache {
    days: HashMap<(String, NaiveDate), Arc<Day>>,
    buildings: HashMap<String, (String, String, String)>,
    lists: VecDeque<List>,
}
struct List {
    campus: String,
    building: String,
    block: Block,
    rooms: HashMap<String, String>,
}
impl Cache {
    pub fn locate(&mut self, campus: &str, id: &str, name: &str, building: &str) {
        if !building.is_empty() {
            self.buildings
                .insert(id.into(), (campus.into(), name.into(), building.into()));
        }
    }
    pub fn building(&self, campus: &str, id: &str, name: &str) -> Option<String> {
        self.buildings
            .get(id)
            .filter(|(c, n, _)| c == campus && n == name)
            .map(|(_, _, b)| b.clone())
    }
    pub fn lookup(
        &self,
        campus: &str,
        building: &str,
        block: Block,
    ) -> Option<&HashMap<String, String>> {
        self.lists
            .iter()
            .find(|x| x.block == block && x.campus == campus && x.building == building)
            .map(|x| &x.rooms)
    }
    pub fn remember(&mut self, campus: &str, building: &str, block: Block, rooms: &[Value]) {
        self.lists
            .retain(|x| x.block != block || x.campus != campus || x.building != building);
        self.lists.push_front(List {
            campus: campus.into(),
            building: building.into(),
            block,
            rooms: rooms
                .iter()
                .map(|r| (string(&r["id"]), string(&r["name"])))
                .collect(),
        });
        self.lists.truncate(96);
    }
}

#[derive(Default)]
pub(super) struct Day(HashMap<String, (String, u32)>);
impl Day {
    fn parse(data: &Value, count: u32) -> Result<Self> {
        let rows = data["scheduleList"].as_array().ok_or_else(Error::parse)?;
        let periods = data["jcList"].as_array().ok_or_else(Error::parse)?;
        let mut seen = 0;
        let mut fields = Vec::new();
        for item in periods {
            let index = number(&item["jcmc"])?;
            if !(1..=count as usize).contains(&index) {
                return Err(Error::parse());
            }
            let bit = 1u32 << (index - 1);
            if number(&item["jcm"])? != bit as usize || seen & bit != 0 {
                return Err(Error::parse());
            }
            seen |= bit;
            fields.push((format!("rs_{bit}"), bit));
        }
        if periods.len() != count as usize && !rows.is_empty() {
            return Err(Error::parse());
        }
        let mut occupied = HashMap::new();
        for row in rows {
            let id = room_id(row);
            let name = string(&row["cdmc"]);
            if id.is_empty() || name.is_empty() || placeholder(&name) {
                continue;
            }
            let mut mask = 0;
            for (key, bit) in &fields {
                match &row[key] {
                    Value::Null => (),
                    Value::String(label) if label.trim().is_empty() => (),
                    Value::String(_) | Value::Number(_) => mask |= bit,
                    _ => return Err(Error::parse()),
                }
            }
            if occupied.insert(id, (name, mask)).is_some() {
                return Err(Error::parse());
            }
        }
        Ok(Self(occupied))
    }
    pub fn occupied(&self, id: &str, name: &str) -> Option<u32> {
        self.0
            .get(id)
            .filter(|(n, _)| n == name)
            .map(|(_, mask)| *mask)
    }
    pub(super) fn filter(
        &self,
        rooms: &mut Vec<Value>,
        periods: u32,
        unknown: &mut HashSet<String>,
    ) {
        rooms.retain(|room| {
            let id = room["id"].as_str().unwrap_or_default();
            if !self.0.contains_key(id) {
                unknown.insert(id.to_owned());
            }
            self.permits(room, periods)
        });
    }
    fn permits(&self, room: &Value, periods: u32) -> bool {
        self.0
            .get(room["id"].as_str().unwrap_or_default())
            .is_none_or(|(name, mask)| room["name"] == *name && mask & periods == 0)
    }
}
impl Classrooms {
    pub(super) async fn booking_table(&self, campus: &str, d: NaiveDate) -> Result<Value> {
        let _slot = self
            .schedule_slots
            .acquire()
            .await
            .map_err(|_| Error::internal())?;
        let term = string(&self.filters["term"]);
        let (year, part) = split(&term);
        self.session
            .query(
                DAILY,
                PAGE,
                &[
                    ("xnm", year),
                    ("xqm", part),
                    ("xqh_id", campus),
                    ("rq", &d.to_string()),
                    ("cdmc", ""),
                    ("cdjylx", ""),
                    ("sfbhkc", ""),
                ],
            )
            .await
    }
    pub(super) async fn bookings(
        &self,
        campus: &str,
        d: NaiveDate,
        count: u32,
        refresh: bool,
    ) -> Result<Arc<Day>> {
        let key = (campus.to_owned(), d);
        if !refresh && let Some(day) = self.cache.lock().days.get(&key).cloned() {
            return Ok(day);
        }
        let raw = self.booking_table(campus, d).await?;
        let day = Arc::new(Day::parse(&raw, count)?);
        self.cache.lock().days.insert(key, day.clone());
        Ok(day)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_building_snapshot_is_specific_to_the_campus_and_time_block() {
        let mut cache = Cache::default();
        cache.locate("1", "r1", "1教201", "33");
        assert_eq!(cache.building("1", "r1", "1教201").as_deref(), Some("33"));
        assert_eq!(cache.building("2", "r1", "1教201"), None);
        assert_eq!(cache.building("1", "r1", "1教203"), None);
        let block = Block {
            weeks: 1 << 17,
            days: 1,
            periods: 64,
        };
        cache.remember("1", "33", block, &[json!({"id":"r1","name":"1教201"})]);
        let snapshot = cache.lookup("1", "33", block).unwrap();
        assert!(snapshot.contains_key("r1") && !snapshot.contains_key("r2"));
        assert!(cache.lookup("2", "33", block).is_none());
        assert!(cache.lookup("1", "28", block).is_none());
        assert!(
            cache
                .lookup(
                    "1",
                    "33",
                    Block {
                        periods: 32,
                        ..block
                    }
                )
                .is_none()
        );
        cache.remember("1", "33", block, &[]);
        assert!(cache.lookup("1", "33", block).unwrap().is_empty());
    }

    #[test]
    fn unknown_booking_days_never_become_confirmed_even_if_later_days_are_clear() {
        let first = Day(HashMap::from([
            ("1".into(), ("A".into(), 0)),
            ("3".into(), ("C".into(), 2)),
            ("4".into(), ("different".into(), 0)),
        ]));
        let next = Day(HashMap::from([
            ("1".into(), ("A".into(), 0)),
            ("2".into(), ("B".into(), 0)),
        ]));
        let mut rooms = ["A", "B", "C", "D"]
            .into_iter()
            .enumerate()
            .map(|(i, name)| json!({"id":(i+1).to_string(), "name":name, "kind":"教室"}))
            .collect();
        let mut unknown = HashSet::new();
        first.filter(&mut rooms, 3, &mut unknown);
        next.filter(&mut rooms, 3, &mut unknown);
        assert_eq!(rooms.len(), 2);
        let data = Candidates {
            rooms: serde_json::from_value(Value::Array(rooms)).unwrap(),
            unknown,
        }
        .availability();
        assert_eq!(data.rooms.len(), 1);
        assert_eq!(data.rooms[0].id, "1");
        assert_eq!(data.unknown.len(), 1);
        assert_eq!(data.unknown[0].id, "2");
    }

    #[test]
    fn time_search_excludes_confirmed_bookings_but_does_not_require_a_directory_entry() {
        let mut data = json!({"jcList":[{"jcm":2,"jcmc":"2"},{"jcm":1,"jcmc":"1"}],
          "scheduleList":[{"cdmc":"1教101","cd_id":"1"},{"cdmc":"1教101","cd_id":"2","rs_2":"排课"}]});
        let day = Day::parse(&data, 2).unwrap();
        assert_eq!(day.occupied("1", "1教101"), Some(0));
        assert_eq!(day.occupied("2", "1教101"), Some(2));
        assert_eq!(day.occupied("3", "1教101"), None);
        let room = json!({"id":"2","name":"1教101"});
        assert!(day.permits(&room, 1));
        assert!(!day.permits(&room, 3));
        assert!(day.permits(&json!({"id":"3","name":"1教101"}), 3));
        assert!(Day::parse(&data, 3).is_err());
        data["jcList"][0]["jcm"] = json!(1);
        assert!(Day::parse(&data, 2).is_err());
    }
}

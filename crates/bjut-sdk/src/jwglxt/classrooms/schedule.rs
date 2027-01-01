use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub term: String,
    pub campus: String,
    pub date: NaiveDate,
    pub room: Option<Room>,
    #[serde(default)]
    pub refresh: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Room {
    pub id: String,
    pub name: String,
}

fn directory(data: &Value) -> Result<Value> {
    let mut seen = HashSet::new();
    let mut rooms = Vec::new();
    for row in data["scheduleList"].as_array().ok_or_else(Error::parse)? {
        let name = string(&row["cdmc"]);
        let id = room_id(row);
        if id.is_empty() || name.is_empty() || placeholder(&name) || !seen.insert(id.clone()) {
            continue;
        }
        rooms.push(json!({"id":id, "name":name, "kind":string(&row["cdlbmc"]),"seats":number(&row["zws"]).ok()}));
    }
    if rooms.is_empty() {
        return Err(Error::parse());
    }
    Ok(json!({"rooms":rooms}))
}

// A blank cell in the booking table is not evidence of availability. Check
// only the remaining slots against the same time search used by the school.
// A positive response covers the whole block. A negative one proves nothing
// about its parts, so narrow it down before marking an individual slot.
fn candidates(occupied: &[Option<u32>], week: u32, count: u32) -> Vec<Block> {
    let mut checks: Vec<Block> = Vec::new();
    for (i, mask) in occupied.iter().enumerate() {
        let periods = ((1 << count) - 1) & !mask.unwrap_or_default();
        if periods == 0 {
            continue;
        }
        if let Some(b) = checks.iter_mut().find(|b| b.periods == periods) {
            b.days |= 1 << i;
        } else {
            checks.push(Block {
                weeks: week,
                days: 1 << i,
                periods,
            });
        }
    }
    checks
}

fn narrow(block: Block) -> Vec<Block> {
    // Check commonly shared free periods across days first. A single
    // successful evening check can settle all seven evenings at once.
    let parts: Vec<_> = [0x03, 0xfc, 0xf00, 0xfff000]
        .into_iter()
        .map(|mask| block.periods & mask)
        .filter(|&p| p != 0)
        .map(|periods| Block { periods, ..block })
        .collect();
    if parts.len() > 1 {
        return parts;
    }
    if block.days.count_ones() > 1 {
        return (0..7)
            .map(|i| 1 << i)
            .filter(|d| block.days & d != 0)
            .map(|days| Block { days, ..block })
            .collect();
    }
    (0..24)
        .map(|i| 1 << i)
        .filter(|p| block.periods & p != 0)
        .map(|periods| Block { periods, ..block })
        .collect()
}

fn resolves(rooms: &[Value], room: &Room) -> bool {
    rooms
        .iter()
        .any(|r| r["id"] == room.id && r["name"] == room.name)
}

impl Request {
    async fn matches(&self, ctx: &Classrooms, block: Block, room: &Room) -> Result<bool> {
        let _slot = ctx
            .schedule_slots
            .acquire()
            .await
            .map_err(|_| Error::internal())?;
        let building = ctx
            .cache
            .lock()
            .building(&self.campus, &room.id, &room.name);
        let Some(building) = building.filter(|_| block != Block::DIRECTORY) else {
            return Ok(resolves(
                &ctx.free(block, &self.campus, "", "", &room.name).await?,
                room,
            ));
        };
        if !self.refresh
            && let Some(list) = ctx.cache.lock().lookup(&self.campus, &building, block)
        {
            return Ok(list.get(&room.id) == Some(&room.name));
        }
        let list = ctx.free(block, &self.campus, &building, "", "").await?;
        ctx.cache
            .lock()
            .remember(&self.campus, &building, block, &list);
        Ok(resolves(&list, room))
    }

    async fn availability(
        &self,
        ctx: &Classrooms,
        room: &Room,
        week: u32,
        count: u32,
        occupied: &[Option<u32>],
    ) -> Result<Vec<Option<u32>>> {
        // Unlisted or renamed rooms must not turn into a week of apparent bookings.
        if occupied.iter().all(Option::is_none)
            && !self.matches(ctx, Block::DIRECTORY, room).await?
        {
            return Ok(vec![None; occupied.len()]);
        }
        let mut free = vec![0u32; occupied.len()];
        let mut checks = candidates(occupied, week, count);
        while !checks.is_empty() {
            let mut results = stream::iter(checks)
                .map(|block| async move {
                    self.matches(ctx, block, room)
                        .await
                        .map(|found| (block, found))
                })
                .buffered(2);
            let mut pending = Vec::new();
            while let Some((block, found)) = results.try_next().await? {
                if found {
                    for (i, mask) in free.iter_mut().enumerate() {
                        if block.days & (1 << i) != 0 {
                            *mask |= block.periods;
                        }
                    }
                } else if block.days.count_ones() > 1 || block.periods.count_ones() > 1 {
                    pending.extend(narrow(block));
                }
            }
            checks = pending;
        }
        Ok(free.into_iter().map(Some).collect())
    }

    pub(super) async fn run(&self, ctx: &Classrooms) -> Result<Value> {
        let campus = site(&ctx.filters, &self.term, &self.campus)?;
        let start = date(&ctx.filters, "start")?;
        let end = date(&ctx.filters, "end")?;
        if self.date < start || self.date > end {
            return Err(invalid());
        }
        let Some(room) = self.room.as_ref() else {
            // The booking table only lists a subset and often omits building names.
            let _slot = ctx
                .schedule_slots
                .acquire()
                .await
                .map_err(|_| Error::internal())?;
            let list = ctx.free(Block::DIRECTORY, &self.campus, "", "", "").await;
            drop(_slot);
            return match list {
                Ok(rooms) if !rooms.is_empty() => Ok(json!({"rooms":rooms})),
                Ok(_) => directory(&ctx.booking_table(&self.campus, self.date).await?),
                Err(e) => Err(e),
            };
        };
        if self.date.weekday() != chrono::Weekday::Mon
            || [&room.name, &room.id]
                .iter()
                .any(|v| v.trim().is_empty() || v.len() > 256 || v.chars().any(char::is_control))
        {
            return Err(invalid());
        }
        let count = period_count(campus)?;
        let dates = self.date.iter_days().take(7).take_while(|d| *d <= end);
        let days: Vec<Option<u32>> = stream::iter(dates)
            .map(|d| async move {
                ctx.bookings(&self.campus, d, count, self.refresh)
                    .await
                    .map(|day| day.occupied(&room.id, &room.name))
            })
            .buffered(2)
            .try_collect()
            .await?;
        let week = 1 << ((self.date - start).num_days() / 7);
        let available = self.availability(ctx, room, week, count, &days).await?;
        Ok(json!({"date":self.date,"id":room.id,"days":days,"available":available}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn booking_blanks_need_confirmation_and_busy_slots_are_never_candidates() {
        let checks = candidates(&[None, Some(13), Some(0), Some(15)], 1 << 17, 4);
        assert_eq!(
            checks,
            [
                Block {
                    weeks: 1 << 17,
                    days: 5,
                    periods: 15
                },
                Block {
                    weeks: 1 << 17,
                    days: 2,
                    periods: 2
                },
            ]
        );
        let room = Room {
            id: "226".into(),
            name: "1教226".into(),
        };
        assert!(!resolves(
            &[
                json!({"id":"226","name":"旧教室"}),
                json!({"id":"2","name":"1教226"})
            ],
            &room
        ));
        assert!(resolves(&[json!({"id":"226","name":"1教226"})], &room));
    }

    #[test]
    fn negative_blocks_partition_the_candidate_cells_exactly() {
        for mask in [1, 3, 15, 0x810, 0xfff, 0xffffff] {
            let mut checks = candidates(&[Some(0), None, Some(3), Some(mask)], 1, 24);
            let mut singles = [0; 4];
            while let Some(block) = checks.pop() {
                if block.days.count_ones() == 1 && block.periods.count_ones() == 1 {
                    let slot = &mut singles[block.days.trailing_zeros() as usize];
                    assert_eq!(*slot & block.periods, 0);
                    *slot |= block.periods;
                } else {
                    let parts = narrow(block);
                    assert!(parts.len() > 1);
                    checks.extend(parts);
                }
            }
            assert_eq!(singles, [0xffffff, 0xffffff, 0xfffffc, 0xffffff & !mask]);
        }
    }
}

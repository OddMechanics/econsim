// TV checks (npm run test:tv): present day, so a city's station airs its
// shows from day one, and the program guide has videos to play.
import assert from 'node:assert/strict';
import { onFinished } from '../src/sim/hooks';
import { tvHourly, watchMinute } from '../src/sim/media';
import { deserialize, serialize } from '../src/sim/save';
import { createState, Simulation } from '../src/sim/sim';
import { setTask } from '../src/sim/tasks';
import { TV_SCHEDULE } from '../src/sim/television';
import { PROGRAMS } from '../src/ui/tvPrograms';

assert.ok(PROGRAMS.length > 0 && PROGRAMS.every((p) => p.url.startsWith('https://')));

const city = new Simulation(createState(147));
const { ctx, state } = city;
assert.ok(state.people.length > 0);

// Make a finished building on day one a studio, open it the normal way, and staff it.
const station = state.firms.find((f) => f.sites.some((id) => ctx.bById.get(id)?.built));
assert.ok(station);
const studio = station.sites.map((id) => ctx.bById.get(id)).find((b) => b?.built);
assert.ok(studio);
station.kind = 'studio';
studio.kind = 'studio';
for (const fn of onFinished) fn(ctx, studio);
assert.ok(station.channel, 'a finished studio goes on the air');
const presenter = state.people[0];
presenter.inside = studio.id;
setTask(ctx, presenter, 'Present a show', [{ k: 'ownWork', bid: studio.id, until: 23 * 60 }]);
const onAir = () => state.broadcasts.find((b) => b.id === station.channel?.onAir)?.show;

for (const [hour, show] of Object.entries(TV_SCHEDULE)) {
  state.tick = Number(hour) * 60;
  tvHourly(ctx);
  assert.equal(onAir(), show!.show, `day one, ${hour}:00`);
}
state.tick = 7 * 60;
tvHourly(ctx);
assert.equal(watchMinute(ctx, presenter), `Morning News on ${station.channel.name}`);
state.tick = 3 * 60; // nothing scheduled at night
tvHourly(ctx);
assert.equal(onAir(), undefined);

const copy = new Simulation(deserialize(serialize(state)));
assert.equal(copy.ctx.fById.get(station.id)?.channel?.name, station.channel.name);
console.log('TV checks passed.');

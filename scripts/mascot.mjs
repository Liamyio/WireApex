// Lightweight warm-toned fallbacks if both custom and bundled images fail. Run "node scripts/mascot.mjs" to regenerate the six static poses.
import { writeFileSync } from 'node:fs'
const colors = {
  idle: '#cea371',
  scanning: '#5e9cb1',
  connected: '#55a388',
  crcError: '#eb6559',
  timeout: '#978aa6',
  wavePause: '#dc7456',
}
const mirror = (s) => s + `<g transform="translate(280) scale(-1 1)">${s}</g>`
const sparkle = (x, y, r, c = '#ffe2a0') =>
  `<path transform="translate(${x} ${y}) scale(${r / 10})" fill="${c}" stroke="none" d="M0-10Q1-1 9 0Q1 1 0 10Q-1 1-9 0Q-1-1 0-10"/>`
const star = (
  x,
  y,
  r,
  a = 0,
) => `<g transform="translate(${x} ${y}) rotate(${a}) scale(${r / 10})" stroke="#8c513a" stroke-width="1.5">
  <path fill="url(#gold)" d="M0-11 3.6-4 11-3 5 2 6 10 0 6-7 10-6 2-11-3-3.3-4Z"/>
  <path stroke="#fff8df" fill="none" stroke-width="1.8" d="M-6.5-1-2-2 0-7"/>
</g>`
const circle = (x, y, r, c) => `<circle cx="${x}" cy="${y}" r="${r}" stroke="none" fill="${c}"/>`
const defs = `<defs>
<linearGradient id="hair" x2=".15" y2="1"><stop stop-color="#fedeb6"/><stop offset=".35" stop-color="#e4ab80"/><stop offset=".75" stop-color="#c07a58"/><stop offset="1" stop-color="#955638"/></linearGradient>
<linearGradient id="locks" x2=".3" y2="1"><stop stop-color="#edb794"/><stop offset=".55" stop-color="#c07a58"/><stop offset="1" stop-color="#edb794"/></linearGradient>
<linearGradient id="skin" x2="0" y2="1"><stop stop-color="#ffcdcf"/><stop offset=".6" stop-color="#fff0e5"/><stop offset="1" stop-color="#ffdfdb"/></linearGradient>
<linearGradient id="iris" x2="0" y2="1"><stop stop-color="#472318"/><stop offset=".42" stop-color="#87502c"/><stop offset=".78" stop-color="#cb8636"/><stop offset="1" stop-color="#ffde83"/></linearGradient>
<linearGradient id="coat" x2="0" y2="1"><stop stop-color="#fff2dc"/><stop offset="1" stop-color="#dcb697"/></linearGradient>
<linearGradient id="gold" x2=".3" y2="1"><stop stop-color="#fffbcf"/><stop offset="1" stop-color="#ffb856"/></linearGradient>
<radialGradient id="blush"><stop stop-color="#ff96a6" stop-opacity=".86"/><stop offset="1" stop-color="#ff92a4" stop-opacity="0"/></radialGradient>
<linearGradient id="pink" x2=".3" y2="1"><stop stop-color="#ffbe91"/><stop offset="1" stop-color="#d07a5d"/></linearGradient>
</defs>`

function draw(pose, accent) {
  const nap = pose === 'idle',
    scan = pose === 'scanning',
    online = pose === 'connected',
    error = pose === 'crcError',
    tired = pose === 'timeout',
    pause = pose === 'wavePause'
  const eye = nap
    ? `<path stroke="#472318" stroke-width="3.5" fill="none" d="M102 114q10 10 22 1m-17 3-4 2"/>`
    : tired
      ? `<path fill="#fff" stroke="none" d="M102 114q9 23 23 0"/><path fill="url(#iris)" d="M106 114q0 18 15 9l1-9" stroke="none"/><path stroke="#472318" stroke-width="4" d="m101 113 22 2"/>${circle(118, 118, 2.4, 'white')}`
      : error
        ? `<ellipse cx="113" cy="114" rx="12.5" ry="14" fill="#fff9f5"/><ellipse cx="114" cy="115" rx="5.8" ry="8" fill="url(#iris)"/>${circle(117, 111, 2.7, '#fff')}<path d="m98 103 8 1" stroke="#87502c"/>`
        : `<path fill="#fff9fa" stroke="none" d="M100 112c1-14 21-15 26 0 6 23-28 23-26 0Z"/>
 <ellipse cx="114.5" cy="114.5" rx="10.8" ry="14.2" fill="url(#iris)" stroke="#472318" stroke-width="1.35"/>
 <ellipse cx="115" cy="113" rx="5" ry="8.5" fill="#472318" stroke="none"/>
 <path d="M106 121q8 7 17-1-6 14-17 1" fill="#ffde83" stroke="none"/>
 <path fill="#472318" stroke="none" d="M126 112q-3-18-19-13l-6-4 1.5 6-7-2 6 7-4.5-.5 4.5 7q5-17 24.5-.5Z"/>
 <path fill="none" stroke="#472318" d="M101 111q10-18 24-2" stroke-width="3.4"/>
 ${circle(109, 108, 4.2, '#fff')}${circle(119, 113, 1.9, '#fff')}${circle(110, 120, 1.25, '#ffde83')}${sparkle(120, 121, 4, '#fffce5')}`
  const back = `<path d="M93 174Q47 150 46 181C38 216 94 208 80 190 76 184 62 195 63 180Q68 174 94 194" fill="url(#locks)"/>
 <path d="M172 182Q212 209 220 166C223 148 204 149 210 138 219 124 240 144 237 166Q231 222 169 196" fill="url(#locks)"/>
 <path d="M217 150c-12-5-10-17 0-16 10 0 19 13 18 20l-6-6-2 7-5-8-1 6Z" fill="#fee9d4" stroke="none"/>
 <path d="M80 107Q76 146 63 152L74 153Q66 168 58 167Q60 184 83 178L75 188Q100 206 127 183H155Q193 204 208 188L200 181Q219 184 226 169Q212 166 209 151L219 153Q200 141 202 104Z" fill="url(#locks)"/>
 ${mirror(`<path d="M87 127q-15 32-30 38l15-1-7 9q23-3 24-14-5 16-18 23 23 7 36-26" fill="#e4ab80" stroke="#955638" stroke-width="1.7"/>
 <path fill="none" stroke="#fedeb6" stroke-width="2" d="M82 147q-4 10-11 13"/>`)}`
  const body = `<path fill="#fff2dc" d="M109 149Q123 135 140 145Q154 137 171 149L182 186Q164 207 140 195Q117 208 98 185Z"/>
 <path fill="url(#coat)" d="M113 147Q140 132 166 147L177 185Q138 203 103 185Z"/>
 <path fill="none" stroke="#dcb697" stroke-width="2" d="M108 181Q141 196 172 181"/>
 ${mirror(`<path fill="#fff2dc" d="M114 144L139 158 133 166 112 157Z"/>
 <path fill="#8c513a" d="M109 180q12-8 23 3l2 12q9 16-13 14-15-6-12-29"/>
 <path fill="#fee9d4" d="M108 177q11-5 23 4l2 10-11 6-13-8Z"/>
 <path fill="#8c513a" d="M108 183c-13-3-16 10-6 20 6 5 18 9 23 2 6-8-10-21-17-22Z"/>
 <path fill="#8c513a" stroke="#fee9d4" stroke-width="1.6" d="M107 188c-11-2-7 14 9 17 11 2-1-15-9-17Z"/>
 <path stroke="#fee9d4" stroke-width="2.6" d="m112 183 8 5"/>
 <path d="M139 157Q121 141 121 158L124 170 139 163" fill="url(#pink)"/>`)}
 ${star(140, 160, 7, 9)}${circle(140, 174, 2, '#ffe399')}${circle(140, 181, 1.5, '#ffe399')}`
  const ears = mirror(`<g transform="rotate(${nap || tired ? -12 : error ? 9 : 1} 90 64)">
 <path d="M72 82C64 66 62 25 71 19Q83 14 118 50Z" fill="url(#hair)"/>
 <path d="M77 71C72 58 70 31 75 29Q85 30 106 52Z" fill="#ffbe91" stroke="#955638" stroke-width="2"/>
 <path d="M77 66Q70 59 75 45L82 51 83 41Q93 49 94 58L94 67" fill="#fff2dc" stroke="none"/>
 <path d="M68 51Q65 29 72 22L79 23" fill="none" stroke="#fedeb6" stroke-width="2"/></g>`)
  const head = `${ears}
 <path fill="url(#hair)" d="M71 117C57 80 80 35 121 32Q142 26 165 34C203 39 219 76 207 118L195 146 182 138Q144 160 96 139L81 144Z"/>
 <path d="M145 37Q166 14 145 10Q133 11 137 20Q142 15 145 21L137 34" fill="#e4ab80" stroke-width="2.5"/>
 ${mirror(`<path d="M94 109Q79 96 78 113Q77 128 97 129Z" fill="#ffccce"/>`)}
 <path d="M88 98Q93 67 140 69Q185 72 192 99L191 119Q185 148 140 150Q96 148 89 121Z" fill="url(#skin)" stroke="#87502c" stroke-width="2.5"/>
 ${mirror(`<ellipse cx="105" cy="129" rx="14" ry="7" fill="url(#blush)" stroke="none"/>
 <path stroke="#ef8099" stroke-width="1.2" d="m98 130 2-2m2 3 2-3m2 3 2-3"/>
 <path stroke="#8c513a" stroke-width="1.6" fill="none" d="M105 96q4-4 13-4"/>
 ${eye}`)}
 ${error ? '<path d="M134 139q6-20 12 0Z" fill="#ed80a0" stroke-width="2"/>' : tired ? '<ellipse cx="140" cy="136" rx="3" ry="4" fill="#e88196" stroke-width="1.5"/>' : '<path d="M133 134q3 5 7 0 4 5 7 0" stroke="#8a475d" stroke-width="1.9" fill="none"/>'}
 <path d="M79 102C69 71 94 37 134 39Q190 34 198 92L193 107Q178 101 171 80Q172 91 177 95 164 95 152 80Q154 95 141 108 142 97 133 85 130 98 117 99L120 88Q109 99 95 99L101 86Q93 97 79 102Z" stroke="none" fill="#ffc4cd" opacity=".7"/>
 <path d="M78 96Q71 40 129 33C150 27 201 40 201 95Q179 100 169 73 168 83 175 91 160 90 149 72 154 91 139 104 140 91 132 78 132 92 117 96L121 83Q109 95 94 95L99 82Q94 92 78 96Z" fill="url(#hair)" stroke-width="2.3" stroke="#955638"/>
 <path d="M78 78C83 13 204 13 203 83 190 65 99 50 78 78Z" fill="url(#hair)" stroke="none"/>
 <path d="M82 72Q103 15 170 40" stroke="#fee9d4" stroke-width="2.8" fill="none"/>
 <path d="M94 66Q126 40 184 62L174 66 181 71 166 65 168 69Q147 61 140 64L134 62 132 65Q120 62 111 68L108 64Z" fill="#fee9d4" stroke="none" opacity=".85"/>
 <path fill="none" stroke="#8c513a" stroke-width="1.5" d="M131 59Q127 78 118 85M167 66Q161 56 153 54M144 80Q146 89 142 94"/>
 <path stroke="none" fill="#dcb697" d="M109 77Q92 88 97 74L108 69ZM151 71 163 83 157 74Z"/>
 ${mirror(`<path fill="url(#hair)" stroke="#8c513a" stroke-width="2" d="M84 73C69 88 66 135 77 143L77 134Q82 147 97 150Q91 137 97 122C90 109 93 91 100 80"/>
 <path d="M81 90Q74 122 86 133L84 121 90 126Q84 111 88 91Z" fill="#fedeb6" stroke="none"/>
 <path d="M87 80Q84 85 84 93" stroke="#fee9d4" stroke-width="2.3"/>`)}
 <path d="M168 61 188 79M180 60 166 80" fill="none" stroke="#955638" stroke-width="5"/>
 <path d="M168 61 188 79M180 60 166 80" fill="none" stroke="#dcb697" stroke-width="3"/>
 ${star(99, 74, 12, -18)}${star(111, 65, 5, 10)}${sparkle(150, 54, 5, '#fff')}
 ${
   online
     ? `<path d="M72 101C57 2 222 2 208 101" fill="none" stroke="#8c513a" stroke-width="10"/>
 <path d="M72 101C57 2 222 2 208 101" fill="none" stroke="#bf8453" stroke-width="5"/>
 <path d="M84 53Q130 7 187 45" stroke="#fff2dc" fill="none" stroke-width="2.7"/>
 ${mirror(`<g transform="rotate(-10 72 110)"><rect x="65" y="89" width="22" height="43" rx="9" fill="#8c513a"/>
 <rect x="60" y="94" width="21" height="32" rx="10" fill="#bf8453"/>
 <rect x="61" y="97" width="16" height="26" rx="8" fill="#8c513a" stroke="${accent}" stroke-width="2.3"/>
 ${sparkle(69, 110, 7, accent)}</g>`)}`
     : ''
 }`

  const sleep = nap || tired
  const hand = (x, y, angle = 0) => `<g transform="translate(${x} ${y}) rotate(${angle})">
 <path d="M-9 22Q-13 18-10-3L9-4Q17 18 6 24Z" fill="#fff2dc" stroke-width="2.5"/>
 <path d="M-10 5Q-2 9 11 5L12-2-10-5Z" fill="#d07a5d" stroke-width="1.8"/>
 <path d="M-9-1C-14-13-8-18-4-15C-2-20 2-18 4-16Q14-20 9-5 17-12 13-3Q10 3 4 3Z" fill="url(#skin)" stroke-width="2.1"/>
 <path d="M-5 11L-6 17" fill="none" stroke="#fee9d4" stroke-width="2"/></g>`
  const arms = scan
    ? `${hand(108, 158, 25)}${hand(168, 164, -35)}
 <g transform="rotate(-27 162 111)">
 <rect x="157" y="136" width="11" height="39" rx="5" fill="#8c513a"/>
 <rect x="156" y="137" width="13" height="9" rx="2" fill="url(#gold)"/>
 <circle cx="162" cy="111" r="29" fill="url(#gold)" stroke-width="3"/>
 <circle cx="162" cy="111" r="23.5" fill="#8c513a" stroke-width="1.8"/>
 <circle cx="162" cy="111" r="21.5" fill="#fff4f4" stroke="#6bd9ff" stroke-width="2.5"/>
 <g transform="translate(162 111) scale(1.32) rotate(27) translate(-114 -114)">${eye}</g>
 <circle cx="162" cy="111" r="22" fill="#73e7ff" opacity=".24" stroke="none"/>
 <path fill="none" d="M145 109Q146 98 158 95M176 117l-3 4" stroke="white" stroke-width="3"/>
 </g>${star(201, 99, 8, 15)}`
    : pause
      ? `<g transform="rotate(-6 140 169)"><rect x="98" y="155" width="84" height="25" rx="5" fill="url(#gold)"/>
 ${Array.from({ length: 11 }, (_, i) => `<path d="M${105 + i * 7} 157v${i % 5 ? 5 : 10}" stroke="#945e69" stroke-width="1.5"/>`).join('')}</g>
 ${hand(107, 171, -19)}${hand(174, 166, 23)}<path d="M135 165v8m9-8v8" stroke="#ba593e" stroke-width="4"/>`
      : error
        ? mirror(hand(87, 148, -28))
        : sleep
          ? mirror(hand(113, 153, 10))
          : mirror(hand(117, 172, -46))
  const detail = error
    ? `<g transform="translate(216 28) rotate(14)" fill="#ff819b" stroke="#562343"><path d="M-6-9Q0-13 6-9L3 10H-3Z"/><circle cy="18" r="4.5"/></g>
 <path d="M49 71 37 65 42 53 30 47M223 86l13-8-4-7 12-6" stroke="#ff91aa" fill="none" stroke-width="4"/>`
    : tired
      ? `${circle(217, 58, 3, accent)}${circle(230, 54, 4, accent)}${circle(244, 50, 5, accent)}
 <path d="M92 96Q82 109 91 110Q101 107 92 96Z" fill="#8decff" stroke="#87502c" stroke-width="1.8"/>`
      : nap
        ? `<path fill="#fff1be" stroke-width="2" d="M210 39Q211 61 233 55C225 75 192 58 210 39Z"/>${sparkle(224, 42, 7)}`
        : scan
          ? `${sparkle(227, 71, 13, accent)}${sparkle(244, 86, 6, '#fff')}`
          : pause
            ? `<circle cx="219" cy="57" r="17" fill="#8c513a"/><path d="M214 51v12m10-12v12" stroke="#f8c19d" stroke-width="5"/>`
            : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 224">
 ${defs}
 <ellipse cx="140" cy="200" rx="89" ry="11" fill="#a16f47" opacity=".12"/>
 <g stroke="#754329" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
 ${back}${body}<g transform="translate(0 ${sleep ? 7 : error ? -5 : 0}) rotate(${nap ? -8 : tired ? 6 : scan ? -3 : 0} 140 142)">${head}</g>
 ${arms}${detail}</g>
 ${sparkle(49, 110, 11, accent)}${sparkle(36, 125, 5, '#fedeb6')}${sparkle(244, 121, 7, '#ffdf9a')}
 ${sparkle(58, 79, 5, '#fff8de')}${sparkle(217, 193, 9, '#fee9d4')}${sparkle(91, 200, 6, '#ffdc92')}</svg>`
}
for (const [state, color] of Object.entries(colors)) {
  writeFileSync(
    new URL(`../src/components/mascot/art/${state}.svg`, import.meta.url),
    draw(state, color) + '\n',
  )
}

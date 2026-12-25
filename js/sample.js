/**
 * TRACK DECK v2 — 샘플 미리보기 데이터.
 * 구글 드라이브를 연결하기 전에도 앱의 첫인상을 볼 수 있게 넣어 둔 가짜 작품 6개 · 구간 5개.
 * 실제 기록(localStorage 'dramabox.v1', 이전 이름 때의 키 그대로)과는 완전히 분리된 저장소('dramabox.v1.sample')에만 들어간다.
 * 샘플 재생은 아주 작은 톤의 WAV 블롭을 즉석에서 만들어 쓴다 — 외부 파일을 받지 않는다.
 */

const m = (mm, ss) => mm * 60 + ss;

const W = (id, name, grad, order, tracks) => ({ id, name, grad, order, tracks });
const T = (id, name, sub, duration, sizeMB) => ({ id, name, sub, size: Math.round(sizeMB * 1024 * 1024), duration });

export const SAMPLE_SOURCE = {
  id: 'src_sample',
  label: '샘플 미리보기',
  kind: 'sample',
  folderId: 'sampleFolder01',
  apiKey: '', email: '', name: '', token: '', expiresAt: 0,
  addedAt: 0, lastSync: 0, error: '',
};

export const SAMPLE_WORKS = [
  W('sampleWork01', '유실', ['#FF9A6C', '#F25C7A'], 0, [
    T('sampleTrk0101', '1화 · 첫 눈', '1부', m(22, 40), 52.4),
    T('sampleTrk0102', '2화 · 빈 자리', '1부', m(24, 18), 56.1),
    T('sampleTrk0103', '3화 · 다시, 겨울', '1부', m(25, 12), 58.0),
    T('sampleTrk0104', '4화 · 유실', '2부', m(26, 50), 61.8),
    T('sampleTrk0105', '5화 · 남겨진 말', '2부', m(28, 5), 64.6),
  ]),
  W('sampleWork02', '해후', ['#A78BFA', '#5B6CF0'], 1, [
    T('sampleTrk0201', '1화 · 오래된 편지', null, m(19, 32), 44.9),
    T('sampleTrk0202', '2화 · 같은 창가', null, m(21, 5), 48.6),
    T('sampleTrk0203', '3화 · 비 오는 날', null, m(20, 47), 48.0),
    T('sampleTrk0204', '4화 · 해후', null, m(23, 20), 53.8),
  ]),
  W('sampleWork03', 'PASSION (패션)', ['#FB7185', '#9F1239'], 2, [
    T('sampleTrk0301', '1화 · 첫 만남', null, m(18, 12), 42.0),
    T('sampleTrk0302', '2화 · 무대 뒤', null, m(19, 48), 45.7),
    T('sampleTrk0303', '3화 · 열기', null, m(21, 33), 49.8),
    T('sampleTrk0304', '4화 · 커튼콜', null, m(22, 15), 51.5),
  ]),
  W('sampleWork04', '시맨틱에러', ['#5EEAD4', '#0EA5E9'], 3, [
    T('sampleTrk0401', '1화 · 오류가 아닌 것', null, m(21, 40), 50.2),
    T('sampleTrk0402', '2화 · 학점과 마음', null, m(23, 11), 53.9),
    T('sampleTrk0403', '3화 · 빈칸', null, m(22, 4), 51.2),
    T('sampleTrk0404', '4화 · 정답', null, m(24, 30), 56.9),
    T('sampleTrk0405', '5화 · 시맨틱에러', null, m(25, 2), 58.1),
  ]),
  W('sampleWork05', '반칙', ['#FBBF24', '#F97316'], 4, [
    T('sampleTrk0501', '1화 · 규칙 밖', null, m(17, 55), 41.5),
    T('sampleTrk0502', '2화 · 반칙', null, m(19, 20), 44.8),
    T('sampleTrk0503', '3화 · 한 판 더', null, m(20, 31), 47.6),
    T('sampleTrk0504', '4화 · 종료 whistle', null, m(21, 10), 49.0),
  ]),
  W('sampleWork06', '오프 레코드', ['#60A5FA', '#4C1D95'], 5, [
    T('sampleTrk0601', '프롤로그 · 녹음 시작', null, m(6, 12), 14.4),
    T('sampleTrk0602', '1화 · 꺼진 마이크', null, m(18, 45), 43.4),
    T('sampleTrk0603', '2화 · 노이즈', null, m(20, 2), 46.3),
    T('sampleTrk0604', '3화 · 오프 레코드', null, m(21, 26), 49.6),
  ]),
];

export const SAMPLE_SEGMENTS = [
  {
    id: 'sampleSeg01', workId: 'sampleWork01', trackId: 'sampleTrk0103',
    a: m(12, 34), b: m(14, 10),
    quote: '“그때 네가 돌아오지 않았으면, 나는 계속 기다렸을 거야.”',
    memo: '여기서 처음으로 울컥했다. 목소리 톤이 확 바뀌는 지점.',
    isPrivate: true, at: Date.now() - 1000 * 60 * 12,
  },
  {
    id: 'sampleSeg02', workId: 'sampleWork01', trackId: 'sampleTrk0104',
    a: m(18, 20), b: m(20, 5),
    quote: '“유실된 건 시간이 아니라 우리였어.”',
    memo: '타이틀 콜백. 이 파트만 계속 반복해서 듣는 중.',
    isPrivate: true, at: Date.now() - 1000 * 60 * 50,
  },
  {
    id: 'sampleSeg03', workId: 'sampleWork02', trackId: 'sampleTrk0201',
    a: m(5, 10), b: null,
    quote: '',
    memo: 'BGM 좋다. 새벽에 이어폰으로 듣기.',
    isPrivate: true, at: Date.now() - 1000 * 60 * 60 * 3,
  },
  {
    id: 'sampleSeg04', workId: 'sampleWork04', trackId: 'sampleTrk0401',
    a: m(21, 40), b: m(23, 15),
    quote: '“형, 이건 오류가 아니에요.”',
    memo: '웃긴데 설레는 장면. 대사 주고받는 박자가 좋다.',
    isPrivate: true, at: Date.now() - 1000 * 60 * 60 * 5,
  },
  {
    id: 'sampleSeg05', workId: 'sampleWork01', trackId: 'sampleTrk0103',
    a: m(8, 5), b: null,
    quote: '“네가 없는 겨울은 늘 이 자리에서 멈춰 있어.”',
    memo: '시작하자마자 분위기를 잡는 독백. 여기부터 다시 듣기.',
    isPrivate: true, at: Date.now() - 1000 * 60 * 60 * 9,
  },
];

export const SAMPLE_POSITIONS = {
  sampleTrk0101: { t: m(15, 40), d: m(22, 40), at: Date.now() - 1000 * 60 * 60 * 26 },
  sampleTrk0103: { t: m(13, 2), d: m(25, 12), at: Date.now() - 1000 * 60 * 80 },
  sampleTrk0201: { t: m(6, 48), d: m(19, 32), at: Date.now() - 1000 * 60 * 60 * 4 },
  sampleTrk0402: { t: m(2, 47), d: m(23, 11), at: Date.now() - 1000 * 60 * 60 * 6 },
};

export const SAMPLE_RECENT = [
  { workId: 'sampleWork01', trackId: 'sampleTrk0103', at: Date.now() - 1000 * 60 * 80 },
  { workId: 'sampleWork02', trackId: 'sampleTrk0201', at: Date.now() - 1000 * 60 * 60 * 4 },
  { workId: 'sampleWork04', trackId: 'sampleTrk0402', at: Date.now() - 1000 * 60 * 60 * 6 },
];

/** 샘플 작품 트랙 → 아주 작은 톤의 WAV 블롭 URL (한 번 만들면 재사용) */
const audioUrls = new Map();
export function sampleAudioUrl(track) {
  const id = track && track.id;
  if (!id) return '';
  if (audioUrls.has(id)) return audioUrls.get(id);
  const sr = 8000;
  const secs = Math.max(5, Math.min(3600, Math.round(Number(track.duration) || 60)));
  const n = sr * secs;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i += 1) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  w(36, 'data'); v.setUint32(40, n, true);
  // 거의 들리지 않는 낮은 사인파 (8비트 무부호 PCM, 중심값 128)
  for (let i = 0; i < n; i += 1) {
    const t = i / sr;
    v.setUint8(44 + i, 128 + Math.round(3 * Math.sin(2 * Math.PI * 196 * t)));
  }
  const blob = new Blob([buf], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  audioUrls.set(id, url);
  return url;
}

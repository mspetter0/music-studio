/* ============================================================
   TOEIC Speaking 실전 모의고사 — 문항 데이터
   모든 지문·표·질문·모범답안은 시험 유형을 참고해 새로 창작한
   자체 저작물입니다. ETS/YBM 실제 기출 문장을 옮긴 것이 아닙니다.
   ============================================================ */

window.PART_INFO = {
  1: { name: 'Part 1', ko: '지문 읽기', instruction: 'Read the text aloud.', color: '#2563eb' },
  2: { name: 'Part 2', ko: '사진 묘사', instruction: 'Describe the picture in as much detail as you can.', color: '#0d9488' },
  3: { name: 'Part 3', ko: '듣고 답하기', instruction: 'Listen to the question and answer it.', color: '#b45309' },
  4: { name: 'Part 4', ko: '표 보고 답하기', instruction: 'Answer the questions using the information in the table.', color: '#7c3aed' },
  5: { name: 'Part 5', ko: '의견 제시', instruction: 'Express your opinion on the topic.', color: '#be123c' }
};

window.TABLES = {
  set1: {
    title: 'Fall Book Releases',
    subtitle: 'Maple Press · 2026',
    head: ['Release Date', 'Title', 'Author', 'Note'],
    rows: [
      ['September 3', 'The Quiet Harbor', 'J. Bennett', { text: 'Signing event', tone: 'ok' }],
      ['October 1', 'A Map of Small Things', 'R. Alvarez', ''],
      ['October 15', { text: 'The Long Winter', strike: true }, 'J. Bennett', { text: 'Delayed to November', tone: 'warn' }],
      ['November 5', 'Paper Lanterns', 'R. Alvarez', ''],
      ['November 19', 'City of Birds', 'M. Cho', { text: 'Limited edition', tone: 'ok' }]
    ],
    footnote: 'Strikethrough = original date changed.'
  },
  set2: {
    title: 'Marketing Assistant Interviews',
    subtitle: 'Friday, May 16 · Main Office',
    head: ['Time', 'Candidate', 'University', 'Field'],
    rows: [
      ['9:30 a.m.', 'Sarah Kim', 'Hanul University', 'Content Marketing'],
      ['11:00 a.m.', 'David Park', 'Hanul University', 'Social Media'],
      ['1:30 p.m.', 'Emma Lee', 'Sejong College', 'Content Marketing'],
      ['3:00 p.m.', 'James Choi', 'Riverside University', 'Data Analysis'],
      ['4:30 p.m.', 'Lisa Han', 'Sejong College', 'Social Media']
    ],
    footnote: 'All interviews are held in Meeting Room B.'
  },
  set3: {
    title: 'Harbor Business Conference — Day 1',
    subtitle: 'Grand Hall & Conference Rooms',
    head: ['Time', 'Session', 'Speaker', 'Room', 'Note'],
    rows: [
      ['9:00 a.m.', 'Opening Keynote', 'Dr. A. Fischer', 'Grand Hall', ''],
      ['10:30 a.m.', 'Digital Advertising', 'L. Moreno', 'Room 201', ''],
      ['1:00 p.m.', { text: 'Brand Storytelling', strike: true }, 'K. Sato', 'Room 202', { text: 'Moved to 5:30', tone: 'warn' }],
      ['2:30 p.m.', 'Market Research', 'L. Moreno', 'Room 201', ''],
      ['5:30 p.m.', 'Brand Storytelling', 'K. Sato', 'Room 202', { text: 'Time changed', tone: 'warn' }],
      ['6:45 p.m.', 'Networking Reception', '—', 'Rooftop Lounge', { text: 'After sessions', tone: 'ok' }]
    ],
    footnote: 'Sessions run for 60 minutes. Reception ends at 8:00 p.m.'
  }
};

window.EXAM_SETS = [
  /* ======================= SET 1 ======================= */
  {
    id: 'set1',
    label: 'SET 1',
    title: '도심의 오후',
    blurb: '길거리 인사 · 창고 · 여가 활동 · 신간 일정 · 직장 간식',
    tags: ['#광고', '#사내공지', '#길거리', '#창고', '#책 일정표', '#직장 간식'],
    questions: [
      {
        n: 1, part: 1, label: '여름 스포츠용품 세일 광고',
        prep: 45, answer: 45,
        kind: 'passage', title: 'Read the text aloud.',
        passage: 'Summer is just around the corner, and Summit Sports is ready to help you enjoy it. From June 12th to June 18th, all running shoes and athletic clothing are twenty-five percent off at our downtown store. Customers who spend fifty dollars or more will receive a free water bottle and a coupon for their next visit. Our staff can also help you find the right gear for hiking, tennis, and swimming. Stop by Summit Sports on Park Street this week, and get ready for an active summer.',
        model: 'Summer is just around the corner, and Summit Sports is ready to help you enjoy it. From June 12th to June 18th, all running shoes and athletic clothing are twenty-five percent off at our downtown store. Customers who spend fifty dollars or more will receive a free water bottle and a coupon for their next visit. Our staff can also help you find the right gear for hiking, tennis, and swimming. Stop by Summit Sports on Park Street this week, and get ready for an active summer.',
        keys: [
          '첫 문장은 밝은 안내 톤으로, "Summer is just around the corner"에서 살짝 올렸다가 내리기',
          '숫자는 또박또박: June 12th ~ June 18th / twenty-five percent / fifty dollars',
          '나열(running shoes, athletic clothing / hiking, tennis, and swimming)은 앞 항목을 살짝 올리고 마지막만 내리기',
          '강세: twenty-five percent off · free water bottle · coupon',
          '마지막 문장은 권유하듯 부드럽게 마무리'
        ],
        tip: '광고 지문은 "조건 + 혜택"이 핵심입니다. 날짜·할인율·사은품을 강조해 읽으면 억양 점수가 올라갑니다.'
      },
      {
        n: 2, part: 1, label: '사내 무료 건강검진 안내',
        prep: 45, answer: 45,
        kind: 'passage', title: 'Read the text aloud.',
        passage: 'Attention, all employees. The company will offer a free health checkup for staff next Tuesday and Wednesday. Screenings will take place in the second-floor conference room from nine in the morning to four in the afternoon. The checkup includes blood pressure, vision, and hearing tests, and it takes about twenty minutes. Please sign up at the front desk by Friday if you would like to participate. Employees who work the night shift may schedule an appointment on the following Monday. We strongly encourage everyone to take advantage of this service.',
        model: 'Attention, all employees. The company will offer a free health checkup for staff next Tuesday and Wednesday. Screenings will take place in the second-floor conference room from nine in the morning to four in the afternoon. The checkup includes blood pressure, vision, and hearing tests, and it takes about twenty minutes. Please sign up at the front desk by Friday if you would like to participate. Employees who work the night shift may schedule an appointment on the following Monday. We strongly encourage everyone to take advantage of this service.',
        keys: [
          '"Attention, all employees."는 또렷하게 끊고 잠깐 쉬기',
          '날짜·시간: next Tuesday and Wednesday / nine in the morning to four in the afternoon',
          '발음 주의: blood pressure /ˈpreʃər/, vision, hearing, schedule /ˈskedʒuːl/',
          '나열(blood pressure, vision, and hearing tests)은 리듬 있게',
          '마지막 "We strongly encourage ~"는 힘주어 권유하는 톤'
        ],
        tip: '사내 공지 유형은 첫 문장의 호출(Attention)과 마지막 권유 문장이 인상적이어야 합니다.'
      },
      {
        n: 3, part: 2, label: '길거리 — 벤치에 앉은 남자에게 손 흔드는 여자',
        prep: 45, answer: 30,
        kind: 'photo', title: 'Describe the picture in as much detail as you can.',
        image: 'images/street.jpg',
        imageAlt: '햇살 좋은 거리에서 벤치에 앉은 남자에게 손을 흔드는 여자',
        model: 'This picture was taken on a sunny street in the city. On the left, a woman in a white blouse and blue jeans is standing and waving her hand. She is holding a cup of coffee in her other hand. On the right, a man in a brown jacket is sitting on a wooden bench, and he is waving back at her. A bicycle is parked next to the bench. In the background, I can see trees lining the street and several storefronts. It looks like two friends running into each other on a bright afternoon.',
        keys: [
          '장소부터: This picture was taken on a sunny street in the city.',
          '중심 인물: a woman in a white blouse and blue jeans is standing and waving her hand',
          '위치 표현: On the left / On the right / next to the bench / In the background',
          '세부: holding a cup of coffee, a brown jacket, a wooden bench, a bicycle',
          '마무리 추측: It looks like two friends running into each other.'
        ],
        tip: '6칸 구조(장소 → 중심 인물 → 위치별 인물 → 세부 → 배경 → 추측)로 30초를 정확히 나눠 쓰세요. 세부(옷 색·소지품)가 점수를 끌어올립니다.'
      },
      {
        n: 4, part: 2, label: '창고 — 상자 3개와 여자 3명',
        prep: 45, answer: 30,
        kind: 'photo', title: 'Describe the picture in as much detail as you can.',
        image: 'images/warehouse.jpg',
        imageAlt: '창고에서 탁자 위 상자들을 확인하는 세 명의 여자',
        model: 'This picture was taken inside a large warehouse. In the center, three cardboard boxes are stacked on a metal table. Behind the table, three women are standing together. The woman on the left is wearing a red t-shirt and looking down at the boxes, and the woman in the middle is wearing a blue t-shirt. The woman on the right, who is wearing a light blue sweater, is talking on her phone. In the background, there are tall shelves filled with boxes and pallets. They seem to be checking the packages before they are shipped.',
        keys: [
          '장소: inside a large warehouse',
          '중심 사물: three cardboard boxes are stacked on a metal table',
          '위치별 인물: Behind the table, three women are standing together',
          '옷 색 구분: red t-shirt / blue t-shirt / light blue sweater',
          '배경: tall shelves filled with boxes and pallets',
          '추측 마무리: checking the packages before they are shipped'
        ],
        tip: '사물이 중심인 사진은 "사물 → 사람들 → 배경" 순서가 안정적입니다. 색깔로 사람을 구분하면 문장이 길어집니다.'
      },
      {
        n: 5, part: 3, label: '설문 — 마지막으로 놀러 간 때와 동행',
        prep: 3, answer: 15,
        kind: 'audio',
        speak: "I'm conducting a survey about how people spend their free time. When was the last time you went out for fun, and who did you go with?",
        questionText: 'When was the last time you went out for fun, and who did you go with?',
        model: 'The last time I went out for fun was about two weeks ago. I went to a board game café near my apartment with two of my coworkers. We played games for about three hours and had dinner together. It was a great way to relax after a busy week, and I would like to do it again soon.',
        keys: [
          '시간 + 장소 + 동행을 한 번에: about two weeks ago / a board game café near my apartment / two of my coworkers',
          '구체적 세부 하나: played games for about three hours',
          '마무리 한 문장: a great way to relax after a busy week'
        ],
        tip: '15초 문항은 "언제 + 누구와 + 무엇을 + 느낌" 네 조각이면 충분합니다. 첫 문장을 바로 답으로 시작하세요.'
      },
      {
        n: 6, part: 3, label: '설문 — 아침 vs 저녁 활동',
        prep: 3, answer: 15,
        kind: 'audio',
        speak: 'Do you prefer to do activities in the morning or in the evening? Why?',
        questionText: 'Do you prefer to do activities in the morning or in the evening? Why?',
        model: 'I prefer to do activities in the evening. I usually start work early, so my mornings are very busy. In the evening, I have more free time, and the parks and streets are less crowded. Also, I feel more relaxed after dinner, so I can enjoy whatever I am doing. That is why I usually exercise or meet friends at night.',
        keys: [
          '선택을 첫 문장에: I prefer to do activities in the evening.',
          '이유 2개: mornings are busy / more free time and less crowded',
          '개인 상황 한 줄: I feel more relaxed after dinner',
          '마무리: That is why I usually exercise or meet friends at night.'
        ],
        tip: '선호 문항은 "선택 → 이유 → 예시 → 정리" 순서. 이유를 두 개 말하면 15초가 자연스럽게 채워집니다.'
      },
      {
        n: 7, part: 3, label: '설문 — 가장 즐기는 활동과 이유',
        prep: 3, answer: 30,
        kind: 'audio',
        speak: 'What activity do you enjoy the most, and why? Please give specific details.',
        questionText: 'What activity do you enjoy the most, and why? Please give specific details.',
        model: 'The activity I enjoy the most is running. I started running about a year ago, and now I go jogging along the river three times a week. It keeps me healthy, and it also helps me clear my mind after work. When I run, I do not think about my problems, so I always feel refreshed afterward. I also like that I can do it alone without spending much money. That is why I enjoy running more than any other activity.',
        keys: [
          '활동 + 시작 계기: The activity I enjoy the most is running. I started about a year ago.',
          '구체성: go jogging along the river three times a week',
          '이유 2개: keeps me healthy / helps me clear my mind',
          '세부 묘사: I do not think about my problems, so I feel refreshed',
          '마무리: more than any other activity'
        ],
        tip: '30초 문항은 이유 2개 + 구체적 장면 1개가 핵심. "for example" 대신 실제 상황을 한 문장 넣으세요.'
      },
      {
        n: 8, part: 4, label: '신간 일정표 — 첫 책 발매일과 저자',
        prep: 3, answer: 15,
        kind: 'table', tableId: 'set1',
        speak: 'When will the first book be released, and who wrote it?',
        questionText: 'When will the first book be released, and who wrote it?',
        model: 'The first book, The Quiet Harbor, will be released on September 3rd, and it was written by J. Bennett. There will also be a signing event for this book. It is the earliest release on the schedule.',
        keys: [
          '표에서 첫 줄: The Quiet Harbor / September 3',
          '저자: written by J. Bennett',
          'Note 열 활용: a signing event',
          '15초이므로 두 질문(날짜+저자)에만 집중'
        ],
        tip: 'Part 4 Q8은 표의 첫 항목을 묻는 경우가 많습니다. 날짜와 이름을 정확히 읽는 것이 전부입니다.'
      },
      {
        n: 9, part: 4, label: '신간 일정표 — 취소선이 그어진 책',
        prep: 3, answer: 15,
        kind: 'table', tableId: 'set1',
        speak: 'I noticed that one of the titles has a line through it. What happened to that book?',
        questionText: 'I noticed that one of the titles has a line through it. What happened to that book?',
        model: 'The Long Winter was originally scheduled for October 15th, but its release has been delayed. It will now come out in November. The author is J. Bennett, and the delay is shown in the note column of the table.',
        keys: [
          '정정 표현: was originally scheduled for / has been delayed',
          '새 일정: It will now come out in November.',
          '저자 정보로 문장 확장: The author is J. Bennett.',
          '취소선이 있으면 반드시 "changed / delayed / canceled"로 답하기'
        ],
        tip: '취소선·메모가 있는 항목은 반드시 정정 표현으로 답합니다. 원래 날짜를 말한 뒤 새 일정을 붙이면 만점 답안이 됩니다.'
      },
      {
        n: 10, part: 4, label: '신간 일정표 — 한 저자의 책 2권 소개',
        prep: 3, answer: 30,
        kind: 'table', tableId: 'set1', repeat: 2,
        speak: 'I am a big fan of R. Alvarez. Could you tell me about her books in detail?',
        questionText: 'I am a big fan of R. Alvarez. Could you tell me about her books in detail?',
        model: 'R. Alvarez has two books on the schedule. The first one is A Map of Small Things, and it will be released on October 1st. Her second book is Paper Lanterns, which comes out on November 5th. Both books are published by Maple Press. There are no special events listed for them, so readers can simply buy them on the release dates.',
        keys: [
          '두 권을 순서대로: The first one is ~ / Her second book is ~',
          '각 책의 날짜: October 1st / November 5th',
          '공통 정보: published by Maple Press',
          'Note 열이 비어 있으면 "no special events"로 마무리'
        ],
        tip: 'Q10은 30초라 두 항목을 대칭 구조로 말하면 안정적입니다. First ~ / Second ~ 틀을 그대로 쓰세요.'
      },
      {
        n: 11, part: 5, label: '의견 — 회사가 직원에게 무료 간식을 제공해야 하는가',
        prep: 45, answer: 60,
        kind: 'opinion', title: 'Express your opinion on the topic.',
        prompt: 'Some companies provide free snacks to their employees during the workday. Do you think this is a good idea? Give reasons and examples to support your opinion.',
        model: 'I think providing free snacks is a good idea for several reasons. First, it can improve employees\u2019 mood and energy during the workday. When people work for many hours, they often feel tired in the afternoon, and a small snack can help them stay focused. For example, my previous company kept fruit and crackers in the kitchen, and my coworkers always said it helped them get through long meetings. Second, free snacks make the workplace feel more welcoming. Employees feel that the company cares about their well-being, which can increase loyalty and reduce turnover. Of course, companies should offer healthy options and keep the cost reasonable. However, I believe the benefits are much greater than the expense. For these reasons, I strongly support providing free snacks at work.',
        keys: [
          '의견 먼저: I think providing free snacks is a good idea for several reasons.',
          '이유 1 + 예시: improves mood and energy → fruit and crackers at my previous company',
          '이유 2 + 예시: makes the workplace welcoming → increases loyalty',
          '반론 인정: companies should offer healthy options',
          '결론: I strongly support ~'
        ],
        tip: '60초는 "의견 → 이유1+예시 → 이유2+예시 → 반론 인정 → 결론" 5단 구조. 예시는 실제 경험이 가장 자연스럽습니다.'
      }
    ]
  },

  /* ======================= SET 2 ======================= */
  {
    id: 'set2',
    label: 'SET 2',
    title: '강과 골목의 하루',
    blurb: '도시 녹지 칼럼 · 재택근무 칼럼 · 다리·보트 · 빵집 · 면접 일정 · 아이들 활동',
    tags: ['#뉴스 칼럼', '#다리·보트', '#빵집', '#면접 일정표', '#아이들 활동'],
    questions: [
      {
        n: 1, part: 1, label: '칼럼 — 도시의 녹지 공간',
        prep: 45, answer: 45,
        kind: 'passage', title: 'Read the text aloud.',
        passage: 'In this month\u2019s issue, we look at how cities are creating more green space for their residents. As populations grow, many urban neighborhoods have very few parks, and residents often have nowhere to exercise or relax outdoors. This article examines how city planners are turning empty lots and old parking areas into small community gardens and walking paths. We also hear from public health experts about how access to nature can reduce stress and improve well-being. Finally, we explore what local governments can do to make green spaces safer and more comfortable for everyone.',
        model: 'In this month\u2019s issue, we look at how cities are creating more green space for their residents. As populations grow, many urban neighborhoods have very few parks, and residents often have nowhere to exercise or relax outdoors. This article examines how city planners are turning empty lots and old parking areas into small community gardens and walking paths. We also hear from public health experts about how access to nature can reduce stress and improve well-being. Finally, we explore what local governments can do to make green spaces safer and more comfortable for everyone.',
        keys: [
          '차분한 기사 낭독 톤 유지, 문장 첫머리에 살짝 강세',
          '핵심 명사 강조: green space · community gardens · walking paths · well-being',
          '발음 주의: residents /ˈrezɪdənts/, neighborhoods, examine /ɪɡˈzæmɪn/',
          '전환어(In this issue / We also / Finally)에서 잠깐 쉬며 구조를 드러내기'
        ],
        tip: '칼럼은 정보 전달 톤이 중요합니다. 감정 없이 또렷하게, 대신 전환어에서 호흡을 끊어 주세요.'
      },
      {
        n: 2, part: 1, label: '칼럼 — 재택근무와 주거 시장',
        prep: 45, answer: 45,
        kind: 'passage', title: 'Read the text aloud.',
        passage: 'This week\u2019s feature explores how remote work is changing the housing market. Since many employees now spend most of their week at home, demand for larger apartments with dedicated office space has risen sharply. At the same time, some families are moving away from big cities to smaller towns where housing is more affordable. In this article, we speak with real estate agents and economists about these trends and what they mean for the future of our cities. We also offer practical advice for buyers who are looking for a home that can serve as both a living space and a workplace.',
        model: 'This week\u2019s feature explores how remote work is changing the housing market. Since many employees now spend most of their week at home, demand for larger apartments with dedicated office space has risen sharply. At the same time, some families are moving away from big cities to smaller towns where housing is more affordable. In this article, we speak with real estate agents and economists about these trends and what they mean for the future of our cities. We also offer practical advice for buyers who are looking for a home that can serve as both a living space and a workplace.',
        keys: [
          '긴 문장은 의미 단위로 끊기: Since many employees / now spend most of their week at home / demand for larger apartments ...',
          '강세: remote work · housing market · risen sharply · more affordable',
          '발음 주의: economists /ɪˈkɑːnəmɪsts/, affordable /əˈfɔːrdəbl/, estate /ɪˈsteɪt/',
          '마지막 문장은 살짝 내려 마무리'
        ],
        tip: '긴 칼럼 문장은 "주어부 / 동사부"로 끊어 읽으면 자연스럽습니다. especially, sharply 같은 부사에 힘을 주세요.'
      },
      {
        n: 3, part: 2, label: '다리 — 강 위의 보트와 빨간 옷',
        prep: 45, answer: 30,
        kind: 'photo', title: 'Describe the picture in as much detail as you can.',
        image: 'images/bridge.jpg',
        imageAlt: '돌다리 난간에 기대 강 아래 보트를 내려다보는 사람',
        model: 'This picture was taken from a stone bridge over a wide river. On the left, a person in a red jacket and blue jeans is standing by the railing and looking down at the water. Below the bridge, two wooden boats are floating slowly along the river. On the far side of the river, I can see a long line of green trees and some low buildings. The sky is cloudy, so the light is soft. It looks like a quiet, peaceful afternoon.',
        keys: [
          '시점 표현: taken from a stone bridge over a wide river',
          '중심 인물: a person in a red jacket is standing by the railing and looking down',
          '아래 공간 묘사: Below the bridge, two wooden boats are floating slowly',
          '배경: a long line of green trees and some low buildings',
          '분위기: a quiet, peaceful afternoon'
        ],
        tip: '사진에 "아래" 공간이 있으면 Below the bridge처럼 시점을 나눠 설명하세요. 이 한 문장이 차별화 포인트입니다.'
      },
      {
        n: 4, part: 2, label: '빵집 — 카운터에서 봉투를 건네는 직원',
        prep: 45, answer: 30,
        kind: 'photo', title: 'Describe the picture in as much detail as you can.',
        image: 'images/bakery.jpg',
        imageAlt: '빵집 카운터에서 손님에게 종이봉투를 건네는 직원',
        model: 'This picture was taken in a small bakery. In the center, a woman wearing a white shirt and a dark apron is standing behind the wooden counter. She is smiling and handing a paper bag to a customer. The customer, a woman in a beige top and jeans, is reaching out to take the bag. In the display case in front of them, there are many kinds of bread and pastries. In the background, I can see wooden shelves filled with loaves of bread. The shop looks warm and busy.',
        keys: [
          '장소 + 중심 행동: a woman wearing a dark apron is handing a paper bag to a customer',
          '손님 묘사: a woman in a beige top and jeans is reaching out',
          '사물: display case, many kinds of bread and pastries, wooden shelves',
          '마무리 인상: The shop looks warm and busy.'
        ],
        tip: '실내 사진은 조명·분위기 한 문장(The shop looks warm and busy)을 붙이면 30초가 여유롭게 채워집니다.'
      },
      {
        n: 5, part: 3, label: '설문 — 빵집까지 거리와 방문 빈도',
        prep: 3, answer: 15,
        kind: 'audio',
        speak: 'I am conducting a survey about bakeries. How far is the bakery you visit most often from your home, and how often do you go there?',
        questionText: 'How far is the bakery you visit most often from your home, and how often do you go there?',
        model: 'The bakery I visit most often is about a ten-minute walk from my home, so it is very close. It is on the corner of the street near my apartment. I usually go there twice a week, mostly on weekend mornings. I like to buy fresh bread for breakfast, and sometimes I pick up a cake for special occasions.',
        keys: [
          '거리: about a ten-minute walk from my home',
          '빈도: twice a week, mostly on weekend mornings',
          '덧붙임: buy fresh bread for breakfast / a cake for special occasions'
        ],
        tip: '두 가지를 묻는 15초 문항은 각각 한 문장씩, 마지막에 이유 한 문장을 붙이면 완성됩니다.'
      },
      {
        n: 6, part: 3, label: '설문 — 주로 사는 빵',
        prep: 3, answer: 15,
        kind: 'audio',
        speak: 'What do you usually buy when you go to a bakery?',
        questionText: 'What do you usually buy when you go to a bakery?',
        model: 'I usually buy a loaf of whole-wheat bread and a few croissants. I also like to try a new pastry each time I visit. Last week, I bought a cinnamon roll, and it was delicious. If I am meeting friends, I sometimes buy a small cake to share.',
        keys: [
          '대표 품목 2개: a loaf of whole-wheat bread / a few croissants',
          '구체적 최근 경험: Last week, I bought a cinnamon roll',
          '상황 추가: If I am meeting friends, a small cake to share'
        ],
        tip: '구체적 최근 경험 한 줄이 답변을 살립니다. 품목 이름은 정확한 단어로(loaf, croissant, pastry) 말하세요.'
      },
      {
        n: 7, part: 3, label: '설문 — 빵집 선택 기준 (운영시간 vs 가격 vs 종류)',
        prep: 3, answer: 30,
        kind: 'audio',
        options: ['Operating hours', 'Price', 'Variety of bread'],
        speak: 'When you choose a bakery, which of the following is most important to you: operating hours, price, or variety of bread? Choose one and explain why with two reasons.',
        questionText: 'When you choose a bakery, which of the following is most important to you: operating hours, price, or variety of bread? Choose one and explain why with two reasons.',
        model: 'I think operating hours are the most important. First, I usually go to a bakery in the evening after work, so a shop that closes early is not convenient for me. Second, if the hours are long, I can stop by on my way home without planning ahead. For example, the bakery near my home is open until nine, so I can buy fresh bread even on busy days. That is why I always check the closing time before I visit a new bakery.',
        keys: [
          '보기 그대로 선택: I think operating hours are the most important.',
          '이유 1: I usually go in the evening after work.',
          '이유 2: I can stop by without planning ahead.',
          '예시: the bakery near my home is open until nine',
          '마무리: That is why I always check the closing time.'
        ],
        tip: '3택 1 문항은 선택한 보기 표현을 첫 문장에 그대로 넣고, 이유 2개를 First/Second로 나누면 구조 점수가 확실합니다.'
      },
      {
        n: 8, part: 4, label: '면접 일정표 — 첫 면접 시작 시간과 지원자',
        prep: 3, answer: 15,
        kind: 'table', tableId: 'set2',
        speak: 'When does the first interview start, and who is the candidate?',
        questionText: 'When does the first interview start, and who is the candidate?',
        model: 'The first interview starts at 9:30 in the morning, and the candidate is Sarah Kim. She is from Hanul University, and she is interviewing for the content marketing position.',
        keys: [
          '시간: at 9:30 in the morning',
          '지원자: the candidate is Sarah Kim',
          '표의 다른 열로 확장: from Hanul University / content marketing position'
        ],
        tip: 'Q8은 첫 줄만 보면 됩니다. 시간·이름에 표의 한 열을 더하면 15초가 자연스럽게 채워집니다.'
      },
      {
        n: 9, part: 4, label: '면접 일정표 — 같은 대학 지원자 수 정정',
        prep: 3, answer: 15,
        kind: 'table', tableId: 'set2',
        speak: 'Are there three applicants from Hanul University on the schedule?',
        questionText: 'Are there three applicants from Hanul University on the schedule?',
        model: 'No, there are only two. Sarah Kim and David Park are both from Hanul University. Sarah is interviewing at 9:30 in the morning, and David is interviewing at 11:00 for the social media position.',
        keys: [
          '정정으로 시작: No, there are only two.',
          '이름 두 명 제시: Sarah Kim and David Park',
          '시간·분야로 확장: 9:30 / 11:00, social media position'
        ],
        tip: 'Yes/No 문항은 정답이 No일 때 "Actually, there are only two."처럼 바로 정정하는 것이 핵심입니다.'
      },
      {
        n: 10, part: 4, label: '면접 일정표 — 콘텐츠 마케팅 면접 2건',
        prep: 3, answer: 30,
        kind: 'table', tableId: 'set2', repeat: 2,
        speak: 'Could you tell me about the interviews in the content marketing field in detail?',
        questionText: 'Could you tell me about the interviews in the content marketing field in detail?',
        model: 'There are two interviews in the content marketing field. The first one is with Sarah Kim at 9:30 in the morning, and she is from Hanul University. The second one is with Emma Lee at 1:30 in the afternoon, and she is from Sejong College. Both interviews will be held in Meeting Room B.',
        keys: [
          '두 건 예고: There are two interviews in the content marketing field.',
          'First: Sarah Kim, 9:30 a.m., Hanul University',
          'Second: Emma Lee, 1:30 p.m., Sejong College',
          '공통 정보: Meeting Room B'
        ],
        tip: 'Q10은 같은 조건의 행을 모두 찾는 문제입니다. First/Second로 나누고, 놓치기 쉬운 하단 안내(장소)까지 붙이세요.'
      },
      {
        n: 11, part: 5, label: '의견 — 아이들 자유시간을 스포츠·생산적 활동으로 채우기',
        prep: 45, answer: 60,
        kind: 'opinion', title: 'Express your opinion on the topic.',
        prompt: 'Some parents fill their children\u2019s free time with sports and other productive activities. Do you think this is a good idea? Give reasons and examples to support your opinion.',
        model: 'I think it is a good idea, but only to some extent. First, sports and productive activities help children stay healthy and learn good habits. For example, a child who plays soccer every weekend learns teamwork and discipline, and these lessons are useful for the rest of their life. Second, when parents plan activities, children spend less time on screens and are less likely to feel bored. However, children also need free time to play and use their imagination. If every hour is scheduled, they may feel stressed and lose the chance to discover what they truly enjoy. Therefore, I believe parents should encourage sports and productive activities, but they should also leave some unstructured time for their children.',
        keys: [
          '균형 의견: a good idea, but only to some extent',
          '이유 1 + 예시: teamwork and discipline → a child who plays soccer',
          '이유 2: less time on screens',
          '반론: children need free time and imagination',
          '결론: encourage activities, but leave unstructured time'
        ],
        tip: '"완전 찬성/반대"보다 "조건부 찬성"이 60초를 채우기 쉽습니다. However로 반대 논리를 한 번 넣으면 논리 점수가 올라갑니다.'
      }
    ]
  },

  /* ======================= SET 3 ======================= */
  {
    id: 'set3',
    label: 'SET 3',
    title: '연습실에서 회의장까지',
    blurb: '항공 안내 · 피트니스 광고 · 기타·드럼 · 교실 발표 · 헬스장·영화 · 컨퍼런스 일정 · 리더의 자질',
    tags: ['#항공 안내', '#시설 광고', '#음악 연습실', '#교실 발표', '#컨퍼런스 일정표', '#리더의 자질'],
    questions: [
      {
        n: 1, part: 1, label: '공항 — 마지막 탑승 안내방송',
        prep: 45, answer: 45,
        kind: 'passage', title: 'Read the text aloud.',
        passage: 'Good morning, passengers. This is the final boarding call for Flight 712 to Seattle. The gate will close in ten minutes, so please proceed to Gate 22 immediately if you have not yet boarded. Passengers with small children may board at any time. Because of strong winds this morning, our departure has been delayed by about thirty minutes, and we now expect to take off at eleven twenty. Please keep your boarding pass ready, and place any large bags in the overhead compartment. Thank you for your patience, and we wish you a pleasant flight.',
        model: 'Good morning, passengers. This is the final boarding call for Flight 712 to Seattle. The gate will close in ten minutes, so please proceed to Gate 22 immediately if you have not yet boarded. Passengers with small children may board at any time. Because of strong winds this morning, our departure has been delayed by about thirty minutes, and we now expect to take off at eleven twenty. Please keep your boarding pass ready, and place any large bags in the overhead compartment. Thank you for your patience, and we wish you a pleasant flight.',
        keys: [
          '안내방송 톤: 차분하고 또렷하게, 승객을 향해 말하듯',
          '숫자·시각 정확히: Flight 712 / ten minutes / Gate 22 / eleven twenty',
          '발음 주의: departure /dɪˈpɑːrtʃər/, compartment /kəmˈpɑːrtmənt/, Seattle',
          '마지막 인사 문장은 따뜻하게 내리기'
        ],
        tip: '공항 안내는 숫자와 게이트 번호가 점수 포인트입니다. 숫자를 또박또박 읽고 "Thank you for your patience"에서 톤을 부드럽게 마무리하세요.'
      },
      {
        n: 2, part: 1, label: '광고 — 피트니스 센터 신규 회원',
        prep: 45, answer: 45,
        kind: 'passage', title: 'Read the text aloud.',
        passage: 'Looking for an easy way to stay in shape this winter? Join the Riverside Fitness Center today. For a limited time, new members can enjoy three months of membership for the price of two. Our center offers a fully equipped gym, an indoor swimming pool, and more than forty group classes every week, including yoga and spinning. Personal trainers are available for one-on-one sessions at a discounted rate. Visit our front desk before December 31st to sign up, or call us to schedule a free tour of the facility.',
        model: 'Looking for an easy way to stay in shape this winter? Join the Riverside Fitness Center today. For a limited time, new members can enjoy three months of membership for the price of two. Our center offers a fully equipped gym, an indoor swimming pool, and more than forty group classes every week, including yoga and spinning. Personal trainers are available for one-on-one sessions at a discounted rate. Visit our front desk before December 31st to sign up, or call us to schedule a free tour of the facility.',
        keys: [
          '첫 의문문은 끝을 올려 시선을 끌기',
          '혜택 강조: three months of membership for the price of two',
          '나열 리듬: a fully equipped gym / an indoor swimming pool / more than forty group classes',
          '발음 주의: equipped /ɪˈkwɪpt/, facility /fəˈsɪləti/, January 아님 December 31st',
          '마지막은 행동을 유도하듯 자신 있게'
        ],
        tip: '광고의 핵심은 "혜택 문장". three months for the price of two를 가장 또렷하게 읽으세요.'
      },
      {
        n: 3, part: 2, label: '연습실 — 기타 치는 남자와 드럼 치는 여자',
        prep: 45, answer: 30,
        kind: 'photo', title: 'Describe the picture in as much detail as you can.',
        image: 'images/music.jpg',
        imageAlt: '연습실에서 기타를 치는 남자와 드럼을 치는 여자',
        model: 'This picture was taken in a small music practice room. On the left, a woman in a black shirt is sitting and playing the drums. She is holding a drumstick and looking toward the man. On the right, a man in a dark t-shirt is standing and playing an acoustic guitar. Between them, there is an amplifier on the floor with cables around it. In the background, I can see soundproofing panels and a framed picture on the wall. They look like a band practicing together.',
        keys: [
          '장소: in a small music practice room',
          '왼쪽 인물: a woman is sitting and playing the drums / holding a drumstick',
          '오른쪽 인물: a man is standing and playing an acoustic guitar',
          '주변 사물: an amplifier on the floor, cables',
          '배경·추측: soundproofing panels / a band practicing together'
        ],
        tip: '두 사람이 각각 다른 악기를 연주하는 사진은 "왼쪽 → 오른쪽 → 주변 사물 → 배경" 순서가 가장 안정적입니다.'
      },
      {
        n: 4, part: 2, label: '교실 — 발표하는 여자와 노트북 쓴 학생들',
        prep: 45, answer: 30,
        kind: 'photo', title: 'Describe the picture in as much detail as you can.',
        image: 'images/classroom.jpg',
        imageAlt: '교실에서 칠판 앞에 서서 발표하는 여자와 노트북을 쓰는 학생들',
        model: 'This picture was taken in a bright classroom. In the center, a woman in a black blazer and a white top is standing in front of a large whiteboard. She is giving a presentation and gesturing with her hand as she speaks. Around her, several students are sitting at long tables and listening to her. On the tables, there are laptops, papers, and a cup of coffee. Through the large windows on the right, I can see another building outside. It seems like a university class or a workshop.',
        keys: [
          '장소: in a bright classroom',
          '중심 인물: a woman in a black blazer is standing in front of a whiteboard',
          '동작: giving a presentation and gesturing with her hand',
          '주변 인물·사물: students sitting at long tables, laptops, papers',
          '창밖 배경 + 추측: a university class or a workshop'
        ],
        tip: '발표 사진은 발표자의 복장과 손동작을 먼저, 그다음 청중과 책상을 묘사하세요. 창밖 배경 한 문장이 차별화됩니다.'
      },
      {
        n: 5, part: 3, label: '설문 — 집 근처 헬스장과 이용 빈도',
        prep: 3, answer: 15,
        kind: 'audio',
        speak: 'I am conducting a survey about exercise habits. Is there a gym near your home, and how often do you go there?',
        questionText: 'Is there a gym near your home, and how often do you go there?',
        model: 'Yes, there is a gym about fifteen minutes from my home by bus. I go there three times a week, usually on Tuesday and Thursday evenings and Saturday mornings. I mostly use the treadmill and free weights, and sometimes I join a stretching class.',
        keys: [
          'Yes로 시작: Yes, there is a gym about fifteen minutes from my home.',
          '빈도: three times a week / Tuesday and Thursday evenings',
          '구체 활동: treadmill, free weights, a stretching class'
        ],
        tip: 'Yes/No 문항은 Yes/No + 위치 + 빈도 + 구체 활동 순서로 15초를 채웁니다.'
      },
      {
        n: 6, part: 3, label: '설문 — 실내 운동 vs 야외 운동',
        prep: 3, answer: 15,
        kind: 'audio',
        speak: 'Do you prefer to exercise indoors or outdoors? Why?',
        questionText: 'Do you prefer to exercise indoors or outdoors? Why?',
        model: 'I prefer to exercise outdoors. When I run outside, I can enjoy fresh air and change my scenery, which makes exercise less boring. I also feel more motivated when the weather is nice. Of course, on rainy or very cold days, I go to a gym, but on most days I would rather be outside.',
        keys: [
          '선택: I prefer to exercise outdoors.',
          '이유: fresh air, change my scenery, less boring',
          '예외 상황: on rainy days, I go to a gym'
        ],
        tip: '"Of course, on rainy days ~"처럼 예외를 인정하면 자연스럽고 유창해 보입니다.'
      },
      {
        n: 7, part: 3, label: '설문 — 친구와 볼 영화 (SF vs 코미디 vs 액션)',
        prep: 3, answer: 30,
        kind: 'audio',
        options: ['Science fiction', 'Comedy', 'Action'],
        speak: 'Which type of movie would you choose to watch with your friends: science fiction, comedy, or action? Choose one and explain why with two reasons.',
        questionText: 'Which type of movie would you choose to watch with your friends: science fiction, comedy, or action? Choose one and explain why with two reasons.',
        model: 'I would choose a comedy. First, comedy helps me reduce stress. My friends and I are usually busy during the week, so we want to laugh and relax when we meet. Second, comedies are easy for everyone to enjoy. Even if my friends have different tastes, they can all laugh at the same jokes, and we always have something to talk about afterward. For example, we watched a comedy last month, and we still repeat the funny lines. That is why I prefer comedies with my friends.',
        keys: [
          '선택: I would choose a comedy.',
          '이유 1: helps me reduce stress',
          '이유 2: easy for everyone to enjoy → different tastes',
          '예시: we watched a comedy last month, and we repeat the lines',
          '마무리: That is why I prefer comedies.'
        ],
        tip: '영화 장르 3택은 "나"보다 "함께 보는 사람"에 초점을 맞추면 이유 2개가 쉽게 나옵니다.'
      },
      {
        n: 8, part: 4, label: '컨퍼런스 일정표 — 개회 시간과 기조 연설자',
        prep: 3, answer: 15,
        kind: 'table', tableId: 'set3',
        speak: 'What time does the conference begin, and who gives the opening keynote?',
        questionText: 'What time does the conference begin, and who gives the opening keynote?',
        model: 'The conference begins at 9:00 in the morning. The opening keynote is given by Dr. A. Fischer, and it takes place in the Grand Hall.',
        keys: [
          '시간: at 9:00 in the morning',
          '연설자: Dr. A. Fischer',
          '장소: in the Grand Hall'
        ],
        tip: 'Dr. A. Fischer처럼 이니셜이 있는 이름은 또박또박 읽으세요. 장소 열까지 붙이면 안정적입니다.'
      },
      {
        n: 9, part: 4, label: '컨퍼런스 일정표 — 시간이 바뀐 세션',
        prep: 3, answer: 15,
        kind: 'table', tableId: 'set3',
        speak: 'I see that one of the sessions has a different time than I expected. What happened to it?',
        questionText: 'I see that one of the sessions has a different time than I expected. What happened to it?',
        model: 'The Brand Storytelling session was originally scheduled for 1:00 p.m., but it has been moved. It will now take place at 5:30 p.m. in Room 202, and the speaker is still K. Sato.',
        keys: [
          '원래 일정: was originally scheduled for 1:00 p.m.',
          '변경: it has been moved / It will now take place at 5:30 p.m.',
          '장소·연사 유지: Room 202 / the speaker is still K. Sato'
        ],
        tip: '변경 문항은 "원래 → 현재" 구조가 만점 공식입니다. 취소선이 그어진 행과 새 시간 행을 모두 확인하세요.'
      },
      {
        n: 10, part: 4, label: '컨퍼런스 일정표 — 광고·마케팅 세션 2개',
        prep: 3, answer: 30,
        kind: 'table', tableId: 'set3', repeat: 2,
        speak: 'I am interested in advertising and marketing. Which two sessions should I attend, and when are they?',
        questionText: 'I am interested in advertising and marketing. Which two sessions should I attend, and when are they?',
        model: 'You should attend two sessions. The first one is Digital Advertising at 10:30 in the morning, with L. Moreno in Room 201. The second one is Market Research at 2:30 in the afternoon, also with L. Moreno in Room 201. If you have time in the evening, the Brand Storytelling session at 5:30 might also be useful for you.',
        keys: [
          '두 세션: Digital Advertising / Market Research',
          '시간·연사·장소: 10:30 a.m. and 2:30 p.m., L. Moreno, Room 201',
          '추가 제안: Brand Storytelling at 5:30 p.m.',
          '30초이므로 첫 두 세션을 확실히, 추가는 한 문장으로'
        ],
        tip: 'Q10은 30초라 두 항목을 정확히 말하는 것이 우선입니다. 시간이 남으면 저녁 세션을 덧붙이세요.'
      },
      {
        n: 11, part: 5, label: '의견 — 리더에게 가장 중요한 자질 (의사소통 vs 시간관리 vs 동기부여)',
        prep: 45, answer: 60,
        kind: 'opinion', title: 'Express your opinion on the topic.',
        prompt: 'Which of the following is the most important quality for a leader: communication skills, time-management skills, or the ability to motivate others? Choose one and explain why, with examples.',
        model: 'I believe the ability to motivate others is the most important quality for a leader. First, a leader cannot achieve anything alone. Even the best plan will fail if team members are not willing to work hard, and a leader who motivates people can bring out their best effort. For example, my former manager always recognized small achievements and explained why our work mattered. As a result, our team worked overtime willingly during a difficult project and finished it on time. Second, motivation helps a team stay positive when problems appear. Communication and time management are also important, but without motivation, people lose energy and ideas. For these reasons, I think the ability to motivate others is the most valuable leadership quality.',
        keys: [
          '3택 중 하나를 첫 문장에: the ability to motivate others',
          '이유 1 + 예시: a leader cannot achieve anything alone → my former manager recognized small achievements',
          '이유 2: motivation helps a team stay positive',
          '다른 보기 인정: Communication and time management are also important, but ~',
          '결론: the most valuable leadership quality'
        ],
        tip: '3택 문항은 고르지 않은 보기를 한 번 인정해 주고 "but"으로 되돌리면 논리 점수가 올라갑니다.'
      }
    ]
  }
];

/* 파트별 연습 — Part 5 추가 주제 (보너스) */
window.EXTRA_OPINIONS = [
  {
    id: 'x1', n: 12, part: 5, label: '보너스 — 그룹 프로젝트와 삶의 기술',
    prep: 45, answer: 60, kind: 'opinion', title: 'Express your opinion on the topic.',
    prompt: 'Do you agree that group projects help students develop life skills? Give reasons and examples to support your opinion.',
    model: 'I agree that group projects help students develop life skills. First, students learn how to communicate with people who have different ideas. In a group project, they have to explain their opinions, listen to others, and sometimes compromise. For example, when I did a group presentation in college, two members wanted completely different topics, so we had to discuss and combine them. Second, group projects teach time management and responsibility. Each person has a deadline, and if one member is late, the whole team is affected. This experience is very similar to working at a company. Of course, group projects can be unfair when one person does all the work, but teachers can prevent this by checking each member\u2019s contribution. Overall, I believe the benefits are greater than the problems.',
    keys: ['찬성 의견 먼저', '이유 1: communication and compromise + 대학 발표 경험', '이유 2: time management and responsibility', '반론: 무임승차 문제 → 교사의 기여도 확인', '결론: benefits are greater'],
    tip: '경험 예시는 "상황 → 갈등 → 해결"로 짧게 만들면 60초 안에 정확히 들어갑니다.'
  },
  {
    id: 'x2', n: 13, part: 5, label: '보너스 — 일과 무관한 취미',
    prep: 45, answer: 60, kind: 'opinion', title: 'Express your opinion on the topic.',
    prompt: 'Some people believe everyone should have a hobby that is completely unrelated to their work. Do you agree? Give reasons and examples.',
    model: 'I strongly agree that people should have a hobby unrelated to their work. First, a different activity helps people recover from stress. If your job requires sitting at a computer all day, cooking or hiking gives your body and mind a complete change. For example, my coworker started pottery classes last year, and she says she forgets about work completely while making bowls. Second, hobbies can give people a new source of confidence. When you learn something outside your job, you feel that you are more than your job title. This can help you stay positive when work is difficult. Some people say they are too busy for hobbies, but even thirty minutes a week can make a difference. For these reasons, I believe everyone should have at least one hobby unrelated to work.',
    keys: ['강한 찬성', '이유 1: stress recovery + 도예 수업 예시', '이유 2: new source of confidence', '반론: too busy → thirty minutes a week', '결론'],
    tip: '"I strongly agree"처럼 강도 표현을 쓰면 AL 답변처럼 들립니다.'
  },
  {
    id: 'x3', n: 14, part: 5, label: '보너스 — 비닐봉투 요금제',
    prep: 45, answer: 60, kind: 'opinion', title: 'Express your opinion on the topic.',
    prompt: 'Some stores charge customers for plastic bags. Do you think this is a good policy? Give reasons and examples.',
    model: 'I think charging for plastic bags is a good policy. First, it reduces the amount of plastic waste. When bags are free, people often take them without thinking, and most of them are thrown away immediately. A small fee makes people bring their own bags. For example, since my local supermarket started charging for bags, I have used a reusable bag every time I shop, and I see many other customers doing the same. Second, the money can be used for environmental projects. Some stores donate the fees to local clean-up programs. Of course, the fee should be low enough that it does not burden poor families. However, I believe a small charge is an effective way to change habits and protect the environment.',
    keys: ['찬성', '이유 1: reduces plastic waste + 마트 예시', '이유 2: money for environmental projects', '반론: burden on poor families → keep the fee low', '결론'],
    tip: '정책 문항은 "효과 + 형평성"을 함께 다루면 논리가 탄탄해집니다.'
  },
  {
    id: 'x5', n: 15, part: 5, label: '보너스 — 가족 모두의 가사분담 (Household Chores)',
    prep: 45, answer: 60, kind: 'opinion', title: 'Express your opinion on the topic.',
    prompt: 'Do you agree or disagree with the following statement? All family members, including older children, should share household chores equally. Give specific reasons and examples to support your opinion.',
    model: 'I agree that all family members, including older children, should share household chores equally. First, doing chores teaches children responsibility and independence. When children wash dishes or do laundry regularly, they learn that they are part of the family and that their actions affect others. For example, my parents asked me to clean the kitchen every evening starting in middle school, and now I can take care of myself without anyone\u2019s help. Second, sharing chores strengthens family bonds and saves time. When everyone does a little, no one has to spend the whole weekend cleaning, so the family can spend that time together instead. In my family, we clean the house together on Saturday mornings and then have lunch, and it has become a time we actually enjoy. Of course, parents should give children tasks that suit their age. Overall, I believe equal sharing of chores benefits both the family and the children.',
    keys: [
      '찬성 의견 먼저: all family members should share household chores equally',
      '이유 1 — 책임감·독립심: children learn they are part of the family → 중학교 때부터 저녁마다 부엌 청소',
      '이유 2 — 가족 유대·시간 절약: everyone does a little → Saturday morning cleaning then lunch together',
      '반론 인정: parents should give children tasks that suit their age',
      '결론: benefits both the family and the children'
    ],
    tip: '가사분담 유형은 "책임감·독립심"과 "유대감·시간 절약" 두 축으로 잡으면 60초가 정확히 채워집니다. 마지막에 연령에 맞는 일을 정하자는 한 문장을 넣으면 균형 잡힌 답변이 됩니다.'
  },
  {
    id: 'x4', n: 16, part: 5, label: '보너스 — 외국어 학습의 장점',
    prep: 45, answer: 60, kind: 'opinion', title: 'Express your opinion on the topic.',
    prompt: 'What are the benefits of learning a foreign language? Give reasons and examples.',
    model: 'I believe learning a foreign language has several important benefits. First, it opens the door to new cultures and people. When you speak someone\u2019s language, even a little, they feel respected, and it is much easier to build a relationship. For example, I studied Spanish for two years, and during a trip to Spain I could talk with local shop owners, which made the trip much more memorable. Second, learning a language improves memory and problem-solving skills. Many studies show that bilingual people are better at focusing on details. Finally, language skills can create career opportunities, because many companies need employees who can work with international clients. For these reasons, I think learning a foreign language is one of the best investments a person can make.',
    keys: ['장점 3개 구조', '이유 1: cultures and people + 스페인 여행 예시', '이유 2: memory and problem-solving', '이유 3: career opportunities', '결론: best investment'],
    tip: '장점을 묻는 문항은 3개까지 말해도 60초에 들어갑니다. 각 이유마다 한 문장 예시를 붙이세요.'
  }
];

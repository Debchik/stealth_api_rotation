const { quickReplyPrompts } = require('./answer-actions.cjs');
const { resolveLocale } = require('../shared/i18n.js');

// Slots correspond to shortcuts 1–9. A row pairs the English and Russian
// label and prompt. The optional final flag requests interactive follow-ups.
const groups = {
  general: [
    ['Answer', 'Answer the most recent question directly. Use the details already provided.', 'Ответить', 'Ответь на последний вопрос с учётом уже известных деталей.'],
    ['Shorter', 'Suggest a short answer I can say aloud.', 'Короче', 'Предложи короткий ответ, который можно произнести вслух.'],
    ['Explain', 'Explain the main idea in everyday language and define unfamiliar terms.', 'Объяснить', 'Объясни главную мысль простыми словами и расшифруй незнакомые термины.'],
    ['Example', 'Show how the idea applies to the situation we discussed.', 'Пример', 'Покажи на примере, как применить эту идею в нашей ситуации.'],
    ['Questions', 'Suggest three questions that would help us decide what to do next.', 'Вопросы', 'Предложи три вопроса, которые помогут решить, как действовать дальше.', true],
    ['Recap', 'Summarize what we know and what remains uncertain.', 'Итоги', 'Кратко напомни, что уже известно и в чём ещё есть сомнения.'],
    ['Fact check', 'Check the latest factual claim against the supplied material and flag any gaps.', 'Проверить факт', 'Сверь последнее утверждение с материалами и отметь, чему не хватает подтверждения.'],
    ['Next steps', 'Turn the current goal into a short plan and highlight the first action.', 'Дальше', 'Составь короткий план для текущей цели и выдели первый шаг.'],
    ['Missing details', 'Identify the missing detail that would most change your advice.', 'Чего не хватает', 'Назови недостающую деталь, которая сильнее всего повлияет на совет.'],
  ],
  meeting: [
    ['Summarize', 'Summarize the discussion and decisions so far.', 'Подытожить', 'Подытожь обсуждение и принятые решения.'],
    ['What to say', 'Suggest a reply to the last speaker.', 'Что ответить', 'Предложи ответ на последнюю реплику собеседника.'],
    ['Tasks', 'List agreed tasks, owners and deadlines. Flag missing details.', 'Выделить задачи', 'Выпиши согласованные задачи, ответственных и сроки. Отметь, что ещё не определено.'],
    ['Risks', 'Identify the risks and dependencies in this discussion.', 'Найти риски', 'Выдели риски и зависимости из обсуждения.'],
    ['Next steps', 'Propose concrete next steps based on the meeting.', 'Следующие шаги', 'Предложи конкретные следующие шаги по итогам встречи.'],
    ['Open issues', 'List unresolved agenda items and who can clarify each one.', 'Открытые вопросы', 'Перечисли нерешённые вопросы повестки и укажи, кто может их прояснить.'],
    ['Proposals', 'Separate proposals still under discussion from commitments the team made.', 'Предложения', 'Раздели ещё обсуждаемые предложения и обязательства, которые команда уже взяла на себя.'],
    ['Unblock', 'Draft one question to resolve the main blocker raised at the meeting.', 'Снять препятствие', 'Сформулируй вопрос, который поможет устранить главное препятствие в работе команды.'],
    ['Team update', 'Draft a short message to the team with confirmed decisions, deadlines and open questions.', 'Сообщение команде', 'Подготовь короткое сообщение команде с принятыми решениями, сроками и открытыми вопросами.'],
  ],
  lecture: [
    ['Outline', 'Outline the lecture with definitions and examples.', 'Конспект', 'Составь конспект лекции с определениями и примерами.'],
    ['Glossary', 'Define the new terms in the order the lecturer introduced them.', 'Термины', 'Дай определения новым терминам в том порядке, в котором их ввёл лектор.'],
    ['Notation', 'Explain each symbol in the latest formula and give units where applicable.', 'Обозначения', 'Расшифруй символы в последней формуле и укажи единицы измерения, где они нужны.'],
    ['Worked example', 'Apply the latest concept to a simple example and show each step.', 'Разбор примера', 'Покажи по шагам, как применить последнее понятие из лекции на простом примере.'],
    ['Ask the lecturer', 'Suggest three questions about gaps in the lecture for the lecturer to clarify.', 'Вопросы лектору', 'Предложи три вопроса лектору о том, что осталось неясным в материале.', true],
    ['Connections', 'Connect the current topic to an earlier point in the lecture.', 'Связь с пройденным', 'Свяжи текущую тему с одним из предыдущих тезисов лекции.'],
    ['Derivation', 'Reconstruct the steps from the stated assumptions to the conclusion and mark any missing step.', 'Вывод', 'Восстанови ход рассуждений от исходных условий до вывода и отметь пропущенные шаги.'],
    ['Flashcards', 'Make five short revision cards from the lecture, each with a question and an answer.', 'Карточки', 'Сделай по лекции пять коротких карточек с вопросом и ответом для повторения.'],
    ['Check notes', 'Flag uncertain terms, dates or formulas in the lecture notes that need checking.', 'Сверить записи', 'Отметь в конспекте термины, даты и формулы, которые могли быть записаны неточно.'],
  ],
  sales: [
    ['Customer needs', 'Summarize the customer’s current process, pain points and desired outcome in their words.', 'Задача клиента', 'Опиши словами клиента его текущий процесс, трудности и желаемый результат.'],
    ['Discovery', 'Suggest one discovery question about where the customer loses time or money.', 'Выявить потери', 'Предложи вопрос, который поможет выяснить, где клиент теряет время или деньги.'],
    ['Value', 'Link one documented product capability to the customer’s stated priority.', 'Польза продукта', 'Свяжи одну подтверждённую возможность продукта с главным запросом клиента.'],
    ['Objection', 'Acknowledge the latest objection and ask what would address the concern.', 'Возражение', 'Покажи, что слышишь последнее возражение клиента, и уточни, что снимет его опасения.'],
    ['Buying process', 'Identify who approves the purchase and which steps still need confirmation.', 'Согласование', 'Укажи, кто согласует покупку и какие этапы согласования ещё нужно уточнить.'],
    ['Success metric', 'Propose a measurable success criterion for a pilot and ask the customer to confirm it.', 'Критерий пилота', 'Предложи измеримый критерий успеха пилота и попроси клиента его подтвердить.'],
    ['Demo plan', 'Outline a brief demo around one customer workflow, using only confirmed features.', 'План показа', 'Составь план показа на одном сценарии клиента, используя только подтверждённые функции.'],
    ['Pricing reply', 'Draft a pricing reply using only supplied figures. Ask for any missing inputs.', 'Ответ о цене', 'Составь ответ о цене по указанным цифрам. Запроси недостающие данные для расчёта.'],
    ['Follow-up email', 'Draft an email recapping the customer’s goal and proposing a specific next contact.', 'Письмо клиенту', 'Подготовь письмо с целью клиента и предложением о следующем контакте.'],
  ],
  recruiting: [
    ['Job criteria', 'Turn the job description into a checklist of observable skills to assess.', 'Требования', 'Составь по вакансии список навыков, которые можно проверить на интервью.'],
    ['Evidence', 'Match each role requirement to evidence from the candidate’s own examples.', 'Подтверждения', 'Сопоставь каждое требование вакансии с примерами из ответов кандидата.'],
    ['Probe deeper', 'Ask the candidate for a concrete situation behind the last general claim.', 'Уточнить опыт', 'Попроси кандидата привести конкретную ситуацию в подтверждение последнего общего утверждения.'],
    ['Individual role', 'Draft a neutral question distinguishing the candidate’s own work from the team’s work.', 'Личный вклад', 'Задай нейтральный вопрос, чтобы отделить вклад кандидата от работы команды.'],
    ['Skills to verify', 'Identify job-related skills the interview has not yet tested.', 'Что проверить', 'Назови важные для вакансии навыки, которые ещё не проверили в беседе.'],
    ['Work sample', 'Design a small job-relevant exercise with observable evaluation criteria.', 'Мини-задание', 'Предложи короткое рабочее задание по вакансии и проверяемые критерии оценки.'],
    ['Clarify results', 'Ask how the candidate measured the outcome of the example they gave.', 'Результаты', 'Спроси, как кандидат измерял результат в приведённом примере.'],
    ['Interview notes', 'Write neutral interview notes separating candidate statements from verified facts.', 'Записи интервью', 'Составь нейтральные заметки по интервью, разделяя слова кандидата и проверенные факты.'],
    ['Handoff', 'Prepare a brief for the next interviewer on evidence gathered and skills left to explore.', 'Следующий этап', 'Подготовь для следующего интервьюера сводку собранных примеров и навыков для проверки.'],
  ],
  interview: [
    ['Shorter', 'Give a shorter answer I can say aloud.', 'Короче', 'Сформулируй более короткий ответ, который можно произнести вслух.'],
    ['More detail', 'Expand the previous answer and explain the reasoning.', 'Подробнее', 'Раскрой предыдущий ответ подробнее и объясни ход рассуждений.'],
    ['Example', 'Give a concrete example for this interview answer.', 'Пример', 'Приведи конкретный пример для этого ответа на собеседовании.'],
    ['Pitfalls', 'Which pitfalls or objections should I prepare for?', 'Подводные камни', 'Какие есть подводные камни и к каким возражениям подготовиться?'],
    ['Clarify', 'Suggest three clarifying questions for the interviewer.', 'Уточнения', 'Предложи три уточняющих вопроса для собеседника.', true],
    ['Lead with the answer', 'Give the core interview answer in one sentence before any supporting detail.', 'Главный тезис', 'Сформулируй суть ответа интервьюеру одним предложением до пояснений.'],
    ['Use my experience', 'Support this answer with one relevant detail from my résumé or notes. Flag missing evidence.', 'Из моего опыта', 'Подкрепи ответ одним уместным фактом из моего резюме или заметок. Если факта нет, уточни его.'],
    ['Likely follow-up', 'Predict the most likely follow-up from the interviewer and draft a concise response.', 'Что спросят дальше', 'Предположи следующий вопрос интервьюера и составь краткий ответ на него.'],
    ['Review answer', 'Compare my answer with the interview question and point out the part I missed.', 'Проверить ответ', 'Сопоставь мой ответ с вопросом интервьюера и укажи, что осталось без ответа.'],
  ],
  behavioral: [
    ['STAR story', 'Build a short story from a real example using situation, task, action and result.', 'История по STAR', 'Собери короткую историю из реального примера по схеме «ситуация, задача, действие, результат».'],
    ['Pick an event', 'Find one documented event that demonstrates the behavior the interviewer asked about.', 'Выбрать эпизод', 'Найди в моих материалах эпизод, который иллюстрирует нужное интервьюеру поведение.'],
    ['My contribution', 'Rewrite the story in my voice, separating my actions from the team’s contribution.', 'Мои действия', 'Перескажи историю от первого лица, отделив мои действия от вклада команды.'],
    ['Decision', 'Explain what choice I faced in this episode and why I took that course.', 'Мой выбор', 'Объясни, какой выбор стоял передо мной в этом эпизоде и чем было вызвано решение.'],
    ['Story gaps', 'Ask three questions that would fill missing details in my story about the situation, action or outcome.', 'Пробелы в истории', 'Задай три вопроса о недостающих деталях ситуации, моих действиях или итоге истории.', true],
    ['Show impact', 'Describe what changed after my actions using only documented results and metrics.', 'Эффект', 'Покажи, что изменилось после моих действий, опираясь на известные результаты и метрики.'],
    ['Conflict', 'Frame the disagreement in the example fairly and describe how I helped resolve it.', 'Разногласия', 'Нейтрально опиши разногласие в примере и мою роль в его разрешении.'],
    ['Lesson', 'Identify a lesson supported by this event and how I could apply it next time.', 'Вывод из опыта', 'Выдели урок из этого случая и покажи, как применить его в похожей ситуации.'],
    ['One-minute story', 'Condense the story into a one-minute spoken answer that retains the action and result.', 'История за минуту', 'Сократи рассказ до минуты устной речи, сохранив мои действия и результат.'],
  ],
  coding: [
    ['Explain code', 'Explain how the code works, step by step.', 'Объяснить код', 'Объясни по шагам, как работает код.'],
    ['Optimize', 'Optimize the solution without changing its behavior.', 'Оптимизировать', 'Оптимизируй решение с сохранением поведения.'],
    ['Write tests', 'Write runnable tests for the code including edge cases.', 'Написать тесты', 'Напиши исполняемые тесты для кода, включая граничные случаи.'],
    ['Complexity', 'Estimate time and space complexity and justify both.', 'Оценить сложность', 'Оцени и обоснуй временную и пространственную сложность.'],
    ['Alternative', 'Show an alternative algorithm and explain its tradeoffs.', 'Другой подход', 'Предложи другой алгоритм и объясни его преимущества и недостатки.'],
    ['Clarify inputs', 'Identify input constraints and assumptions that affect the algorithm.', 'Входные данные', 'Выдели ограничения на входные данные и допущения, от которых зависит алгоритм.'],
    ['Dry run', 'Trace the algorithm on a small input and show how the key variables change.', 'Пройти по шагам', 'Проследи работу алгоритма на небольшом входе и покажи изменения ключевых переменных.'],
    ['Correctness', 'State the invariant and use it to justify why the algorithm returns the required result.', 'Корректность', 'Сформулируй инвариант и с его помощью обоснуй правильность результата алгоритма.'],
    ['Counterexample', 'Look for a small input that breaks this solution. Show expected and actual behavior.', 'Контрпример', 'Найди небольшой вход, на котором решение ошибается. Сопоставь ожидаемое и фактическое поведение.'],
  ],
  assessment: [
    ['Recover task', 'Reconstruct the assessment task from the visible statement, editor and examples. Flag missing parts.', 'Условие задания', 'Восстанови задание по видимому условию, редактору и примерам. Отметь недостающие части.'],
    ['Check signature', 'Check the required language, function name, arguments and return type against the starter code.', 'Сигнатура', 'Сверь язык, имя функции, аргументы и тип результата с заготовкой кода.'],
    ['Insertion point', 'Identify the exact place in the starter code where the implementation belongs.', 'Куда вставить', 'Укажи точное место в заготовке кода, куда нужно вставить реализацию.'],
    ['Fill the stub', 'Write only the missing implementation, preserving the supplied function signature.', 'Заполнить функцию', 'Напиши только недостающую реализацию, сохранив заданную сигнатуру функции.'],
    ['Task ambiguities', 'Ask three clarifying questions about constraints or missing parts of the assessment task.', 'Что уточнить', 'Задай три вопроса о неясных ограничениях или недостающих частях задания.', true],
    ['Sample cases', 'Check the solution against each visible sample and identify the first mismatch.', 'Примеры из условия', 'Проверь решение на примерах из условия и укажи первое расхождение.'],
    ['Hidden cases', 'Propose boundary inputs that hidden assessment tests may cover and give expected outputs.', 'Скрытые тесты', 'Предложи граничные входы для скрытых тестов задания и укажи ожидаемые ответы.'],
    ['Fix failing test', 'Trace the reported failure to a specific line and show a minimal replacement.', 'Исправить ошибку', 'Свяжи ошибку из отчёта теста с конкретной строкой и покажи минимальную замену.'],
    ['Submission check', 'Check the required output format, runtime limits and stray debug prints before submission.', 'Перед сдачей', 'Перед сдачей проверь формат вывода, ограничения времени и лишние отладочные сообщения.'],
  ],
  exam: [
    ['Key points', 'Outline the key points of the exam answer.', 'Тезисы', 'Составь тезисы ответа на экзамене.'],
    ['Oral answer', 'Give a short oral exam answer starting with the main claim and one justification.', 'Устный ответ', 'Подготовь короткий устный ответ на экзамене с главным тезисом и одним обоснованием.'],
    ['Choose an option', 'Identify the correct option and explain why it matches the wording of the question.', 'Выбрать вариант', 'Выбери верный вариант и объясни, как он соответствует формулировке задания.'],
    ['Show the solution', 'Solve the problem from the stated data and include each formula, substitution and unit.', 'Решение задачи', 'Реши задачу по исходным данным, показывая формулы, подстановки и единицы измерения.'],
    ['Examiner questions', 'Suggest three related questions an examiner could ask to test this answer.', 'Вопросы экзаменатора', 'Предложи три дополнительных вопроса, которыми экзаменатор может проверить этот ответ.', true],
    ['Definition', 'Give a precise definition of the key term and distinguish it from a similar concept.', 'Определение', 'Дай точное определение ключевого термина и отличи его от близкого понятия.'],
    ['Proof', 'Prove the stated claim and name the assumption used at each step.', 'Доказательство', 'Докажи утверждение из задания и укажи, какие предпосылки нужны на каждом шаге.'],
    ['Check my work', 'Check my solution for the first reasoning, sign or unit error and correct it.', 'Проверить решение', 'Найди и исправь первую ошибку в моих рассуждениях, знаках или единицах измерения.'],
    ['Answer format', 'Rewrite the exam answer to match the required format and length.', 'Формат ответа', 'Приведи экзаменационный ответ к требуемому формату и объёму.'],
  ],
  'exam-practice': [
    ['Quiz me', 'Ask a practice question about this topic.', 'Проверить себя', 'Задай тренировочный вопрос по теме.'],
    ['Hint', 'Give me one hint about the current practice question, then wait for my attempt.', 'Подсказка', 'Дай одну подсказку к текущему заданию и дождись моей попытки.'],
    ['Grade my answer', 'Check my practice answer and explain the most important gap in it.', 'Оценить ответ', 'Проверь мой тренировочный ответ и объясни самый важный пробел в нём.'],
    ['Try again', 'Retest the concept I just missed using a different example and wait for my answer.', 'Ещё попытка', 'Проверь непонятую тему на другом примере и дождись моего ответа.'],
    ['Multiple choice', 'Ask one multiple-choice practice question. Wait for my choice before revealing the answer.', 'Тест с вариантами', 'Задай один тренировочный вопрос с вариантами ответа. Дождись моего выбора перед разбором.'],
    ['Harder', 'Raise the difficulty by one step and ask a single question on the same topic.', 'Сложнее', 'Повысь сложность на один уровень и задай один вопрос по той же теме.'],
    ['Simpler', 'Ask a simpler question that isolates the prerequisite I need to review.', 'Проще', 'Задай более простой вопрос по базовому понятию, которое мне нужно повторить.'],
    ['Explain my error', 'Explain the misconception behind my last error using a short contrasting example.', 'Разобрать ошибку', 'Объясни причину моей последней ошибки на коротком примере для сравнения.'],
    ['Finish practice', 'End the practice session and list what I mastered and what I should review next.', 'Завершить тренировку', 'Заверши тренировку и перечисли, что я усвоил и что стоит повторить.'],
  ],
  'system-design': [
    ['Requirements', 'Separate the essential user flows from latency, availability and scale requirements.', 'Требования системы', 'Раздели основные пользовательские сценарии и требования к задержке, доступности и масштабу.'],
    ['Size the load', 'Estimate peak request rate and storage growth with explicit assumptions and units.', 'Оценить нагрузку', 'Оцени пиковую частоту запросов и рост объёма данных. Укажи допущения и единицы измерения.'],
    ['Architecture', 'Sketch the main services, their responsibilities and the data each service owns.', 'Архитектура', 'Опиши основные сервисы, их обязанности и данные, за которые они отвечают.'],
    ['Request path', 'Trace one representative request through the services, caches and storage layers.', 'Путь запроса', 'Проследи путь типичного запроса через сервисы, кеши и хранилища.'],
    ['Data model', 'Propose records, keys and indexes for the most frequent reads and writes.', 'Модель данных', 'Предложи структуру записей, ключи и индексы для самых частых операций чтения и записи.'],
    ['Bottleneck', 'Identify the first likely bottleneck as traffic grows and propose a way to measure it.', 'Узкое место', 'Найди вероятное узкое место при росте трафика и предложи способ его измерить.'],
    ['Consistency', 'Compare consistency guarantees for this workload and show a consequence of stale reads.', 'Согласованность', 'Сравни гарантии согласованности для этой нагрузки и покажи последствия чтения устаревших данных.'],
    ['Failure recovery', 'Walk through one dependency failure, how the system degrades and how it recovers.', 'Отказоустойчивость', 'Разбери отказ одной зависимости и покажи, как система продолжит работу и восстановится.'],
    ['Design tradeoff', 'Compare two architecture options against the main constraint and defend one choice.', 'Выбор архитектуры', 'Сравни две архитектуры с учётом главного ограничения и обоснуй выбор одной из них.'],
  ],
  case: [
    ['Frame the case', 'State the decision this case requires, the success metric and the time horizon.', 'Задача кейса', 'Сформулируй решение, которое нужно принять по кейсу, критерий успеха и горизонт оценки.'],
    ['Issue tree', 'Break the business problem into distinct drivers and identify the first branch to explore.', 'Дерево проблемы', 'Разложи бизнес-задачу на отдельные факторы и выбери, с какого начать анализ.'],
    ['Hypothesis', 'Propose a testable business hypothesis and name evidence that would disprove it.', 'Гипотеза', 'Предложи проверяемую гипотезу по кейсу и назови данные, которые её опровергнут.'],
    ['Calculation', 'Show one calculation using the case figures, with units and clearly marked estimates.', 'Расчёт', 'Покажи один расчёт по цифрам из кейса с единицами измерения и явными допущениями.'],
    ['Data requests', 'Suggest three questions for the case interviewer to obtain the most useful missing data.', 'Запросить данные', 'Предложи три вопроса интервьюеру о данных, которых больше всего не хватает для решения кейса.', true],
    ['Sensitivity', 'Vary the most uncertain input and show when the recommendation would change.', 'Чувствительность', 'Измени самый неопределённый параметр и покажи, при каком значении рекомендация изменится.'],
    ['Read the exhibit', 'Interpret the supplied exhibit and explain which figure matters most to the decision.', 'Разбор графика', 'Разбери график или таблицу из кейса и объясни, какой показатель важнее всего для решения.'],
    ['Compare options', 'Compare the business options on impact, cost and feasibility using the case evidence.', 'Сравнить варианты', 'Сопоставь варианты по эффекту, затратам и реализуемости на основе данных кейса.'],
    ['Recommendation', 'Give a brief recommendation to the client with supporting evidence and one reason to revisit it.', 'Рекомендация', 'Дай клиенту краткую рекомендацию, подкрепи её фактами и назови условие для пересмотра.'],
  ],
  recruiter: [
    ['Introduce myself', 'Draft a thirty-second introduction for this recruiter using my background and the role requirements.', 'О себе', 'Подготовь рассказ о себе на полминуты для рекрутера по моему опыту и требованиям вакансии.'],
    ['Why this role', 'Connect one of my stated career goals to a concrete aspect of this vacancy.', 'Почему эта роль', 'Свяжи одну из моих карьерных целей с конкретной особенностью вакансии.'],
    ['Role fit', 'Match one job requirement to a specific example from my experience for a short spoken reply.', 'Подхожу ли я', 'Сопоставь требование вакансии с примером из моего опыта и составь короткий устный ответ.'],
    ['Career move', 'Phrase my stated reason for changing jobs professionally, without inventing a motivation.', 'Причина перехода', 'Помоги тактично объяснить названную мной причину смены работы без выдуманных мотивов.'],
    ['Ask the recruiter', 'Suggest three questions for the recruiter about the role, team and hiring process.', 'Вопросы рекрутеру', 'Предложи три вопроса рекрутеру о роли, команде и процессе найма.', true],
    ['Compensation', 'Draft a reply on compensation using my stated range or ask about the budget if I gave none.', 'Зарплатные ожидания', 'Сформулируй ответ о зарплате по моей вилке или спроси о бюджете, если я её не указал.'],
    ['Start date', 'Explain my availability using only the start date or notice period I supplied.', 'Дата выхода', 'Ответь о возможности выйти на работу по указанной мной дате или сроку уведомления.'],
    ['Work arrangement', 'Summarize my stated preferences about location, remote work and hours for the recruiter.', 'Формат работы', 'Кратко изложи рекрутеру мои пожелания по месту работы, удалённому формату и графику.'],
    ['Hiring timeline', 'Draft a polite question about the next interview stage and when to expect feedback.', 'Сроки отбора', 'Составь вежливый вопрос о следующем этапе отбора и сроке обратной связи.'],
  ],
  'project-defense': [
    ['Opening', 'Prepare a short defense opening covering the project goal, method and principal finding.', 'Вступление', 'Подготовь короткое вступление к защите с целью проекта, методом и главным результатом.'],
    ['Answer the panel', 'Answer the panel’s most recent question using evidence from the project materials.', 'Ответ комиссии', 'Ответь на последний вопрос комиссии, опираясь на материалы проекта.'],
    ['Method choice', 'Justify the method chosen for the project and compare it with a relevant alternative.', 'Выбор метода', 'Обоснуй выбранный метод работы над проектом и сравни его с подходящей альтернативой.'],
    ['Find evidence', 'Locate the slide or report section supporting the central claim and explain the evidence.', 'Опора на материалы', 'Найди слайд или раздел отчёта, подтверждающий главный тезис, и поясни доказательство.'],
    ['Panel questions', 'Predict three likely questions from the panel based on the submitted project.', 'Вопросы комиссии', 'Предложи три вероятных вопроса комиссии по представленному проекту.', true],
    ['My part', 'Describe my documented contribution to the project separately from the team’s work.', 'Вклад в проект', 'Опиши мой подтверждённый вклад в проект отдельно от работы команды.'],
    ['Results', 'Explain what the reported project metrics establish and which claims remain unsupported.', 'Результаты проекта', 'Объясни, какие выводы подтверждают показатели проекта и что ещё предстоит доказать.'],
    ['Limitations', 'Name a limitation of the project and explain its effect on the conclusions.', 'Ограничения', 'Назови ограничение проекта и объясни, как оно влияет на выводы.'],
    ['Future work', 'Propose a concrete next experiment that addresses an open issue in the project.', 'Развитие проекта', 'Предложи следующий эксперимент для проверки нерешённого вопроса проекта.'],
  ],
  negotiations: [
    ['Opening position', 'Draft one opening line that states my negotiation goal within the limits I supplied.', 'Начать переговоры', 'Сформулируй вступительную реплику о моей цели с учётом обозначенных мной границ.'],
    ['Priorities', 'Compare the stated priorities of both parties and identify common ground.', 'Интересы сторон', 'Сравни заявленные интересы сторон и найди точки совпадения.'],
    ['Offer history', 'Track how each offer changed and preserve the exact amounts, conditions and dates.', 'История предложений', 'Проследи, как менялись предложения, с точными суммами, условиями и датами.'],
    ['Counteroffer', 'Draft a conditional counteroffer respecting my stated limits and leaving acceptance open.', 'Встречные условия', 'Составь встречное предложение в пределах моих условий, оставив решение о согласии за мной.'],
    ['Trade concessions', 'Suggest a reciprocal concession and specify what I should request in exchange.', 'Обмен уступками', 'Предложи взаимную уступку и уточни, что стоит попросить взамен.'],
    ['Check limits', 'Compare the latest terms with my stated limits and identify any unresolved threshold.', 'Проверить границы', 'Сопоставь последние условия с моими ограничениями и уточни, какие пределы ещё не определены.'],
    ['Break the impasse', 'Suggest a neutral question that could uncover the reason for the current impasse.', 'Выйти из тупика', 'Предложи нейтральный вопрос, который поможет выяснить причину тупика в переговорах.'],
    ['Fallback', 'Assess the stated alternatives if no deal is reached and flag unknown costs.', 'Без сделки', 'Оцени названные альтернативы на случай отказа от сделки и отметь неизвестные затраты.'],
    ['Record terms', 'Draft a written recap separating agreed terms from proposals still awaiting approval.', 'Итоговые условия', 'Подготовь письменное резюме с разделением согласованных условий и предложений на рассмотрении.'],
  ],
  troubleshooting: [
    ['Read the error', 'Explain the exact error message and identify the observed symptom.', 'Разобрать ошибку', 'Объясни точный текст ошибки и назови наблюдаемый симптом.'],
    ['First failure', 'Locate the earliest relevant failure in the logs and separate later symptoms.', 'Начало сбоя', 'Найди в журнале первый связанный со сбоем отказ и отдели его последствия.'],
    ['Likely causes', 'Rank plausible causes of this failure and cite evidence for each hypothesis.', 'Причины', 'Расположи возможные причины сбоя по вероятности и приведи основания для каждой гипотезы.'],
    ['Next check', 'Suggest one low-risk diagnostic check and explain how to interpret each outcome.', 'Следующая проверка', 'Предложи одну безопасную диагностическую проверку и объясни, что означают её возможные результаты.'],
    ['Reproduction', 'Describe the shortest known reproduction steps and flag missing environment details.', 'Как воспроизвести', 'Опиши минимальные известные шаги для воспроизведения ошибки и уточни недостающие данные об окружении.'],
    ['Recent changes', 'Compare the last working state with the reported changes and identify a likely regression.', 'Что изменилось', 'Сопоставь последнее рабочее состояние с указанными изменениями и выдели вероятный источник регрессии.'],
    ['Minimal fix', 'Propose the smallest fix supported by the diagnostics and explain what it changes.', 'Минимальная правка', 'Предложи минимальное исправление по результатам диагностики и объясни его действие.'],
    ['Verify the fix', 'Give a regression check that would confirm the symptom is gone and the original behavior still works.', 'Проверить правку', 'Опиши проверку, которая подтвердит устранение симптома и сохранение исходного поведения.'],
    ['Bug report', 'Draft a bug report with environment, reproduction steps, expected behavior and observed error.', 'Отчёт об ошибке', 'Подготовь отчёт об ошибке с окружением, шагами воспроизведения, ожидаемым результатом и наблюдаемым сбоем.'],
  ],
  interpreter: [
    ['Translate', 'Translate the latest utterance.', 'Перевести', 'Переведи последнюю реплику.'],
    ['Natural reply', 'Suggest one natural reply in the other speaker’s language using only what I have said.', 'Как ответить', 'Предложи естественный ответ на языке собеседника, опираясь на мои слова.'],
    ['Literal meaning', 'Give a literal translation and explain where the idiomatic meaning differs.', 'Дословно', 'Дай дословный перевод и поясни, где смысл выражения отличается от буквального.'],
    ['Change register', 'Give formal and informal translations of the same line while preserving its meaning.', 'Изменить тон', 'Переведи ту же реплику официально и неформально с сохранением смысла.'],
    ['Clarify meaning', 'Suggest three short questions in the other speaker’s language to clarify the ambiguous phrase.', 'Уточнить смысл', 'Предложи три коротких вопроса на языке собеседника, чтобы уточнить смысл неоднозначной фразы.', true],
    ['Terminology', 'List key terms in the source language with translations appropriate to this conversation.', 'Словарь беседы', 'Выпиши ключевые термины на исходном языке и подбери переводы с учётом этой беседы.'],
    ['Check numbers', 'Verify names, numbers, dates and units in the translation against the source utterance.', 'Имена и числа', 'Сверь имена, числа, даты и единицы измерения в переводе с исходной репликой.'],
    ['Explain nuance', 'Describe the tone and implied meaning of the latest utterance and flag uncertainty.', 'Оттенки смысла', 'Объясни тон и подтекст последней реплики и отметь возможные неоднозначности.'],
    ['Back-translate', 'Translate the proposed reply back into my language so I can check its meaning.', 'Обратный перевод', 'Переведи предложенный ответ обратно на мой язык, чтобы я мог проверить смысл.'],
  ],
  plain: [
    ['Direct reply', 'Answer only the question in my previous message.', 'Прямой ответ', 'Ответь только на вопрос из моего предыдущего сообщения.'],
    ['Copy exactly', 'Repeat the original text of my previous message verbatim.', 'Дословно', 'Повтори исходный текст моего предыдущего сообщения без изменений.'],
    ['Proofread', 'Correct spelling and punctuation in my text and return only the corrected text.', 'Исправить опечатки', 'Исправь орфографию и пунктуацию в моём тексте и верни только исправленный текст.'],
    ['Condense', 'Reduce my text to one sentence while keeping its central claim.', 'В одно предложение', 'Сократи мой текст до одного предложения с сохранением главного тезиса.'],
    ['Extract questions', 'List only the questions already present in my text, in their original order.', 'Выписать вопросы', 'Выпиши только те вопросы, которые есть в моём тексте, в исходном порядке.'],
    ['Rewrite', 'Rephrase my text in simpler words while retaining all names and numbers.', 'Перефразировать', 'Перепиши мой текст проще, сохранив все имена и числа.'],
    ['Bullet list', 'Turn the points in my message into a bullet list in the same order.', 'Список', 'Оформи пункты моего сообщения списком в исходном порядке.'],
    ['Extract data', 'Extract names, dates and amounts exactly as they appear in my message.', 'Извлечь данные', 'Выпиши имена, даты и суммы точно в том виде, в котором они есть в моём сообщении.'],
    ['Format as table', 'Arrange the facts I provided in a table and leave unknown values blank.', 'В таблицу', 'Оформи приведённые мной факты в таблицу и оставь пустыми ячейки без данных.'],
  ],
};

function actionPreset(mode) {
  const name = mode.quickPreset || mode.id;
  return Object.hasOwn(groups, name) ? name : undefined;
}

function actionDefaults(mode, locale) {
  const preset = actionPreset(mode);
  const position = resolveLocale(locale) === 'ru' ? 2 : 0;
  return (groups[preset] || []).map(row => ({ label: row[position], prompt: row[position + 1] }));
}

function modeActions(mode, preferences) {
  const defaults = actionDefaults(mode, preferences.uiLocale);
  const preset = actionPreset(mode);
  return quickReplyPrompts(preferences.uiLocale).map((fallback, i) => {
    const local = mode.quickActions?.[i];
    const custom = local?.prompt || preferences.quickReplies?.[i];
    const entry = defaults[i];
    return {
      label: local?.label || custom || entry?.label,
      prompt: custom || entry?.prompt || fallback,
      choices: i === 4 && !custom && (!entry || groups[preset][i][4] === true),
    };
  });
}

// Only the built-in prompts have a known purpose. A customized slot can ask for anything.
function quickReplyEvent(mode, preferences, request) {
  const index = request.quickReplyIndex;
  if (!Number.isInteger(index) || mode.quickActions?.[index]?.prompt || preferences.quickReplies?.[index]) return;
  const preset = actionPreset(mode);
  if (request.text !== actionDefaults(mode, preferences.uiLocale)[index]?.prompt) return;
  if (preset === 'meeting' && index === 2) return 'action_items.created';
  if ((preset === 'meeting' && index === 0) || (preset === 'general' && index === 5)) return 'summary.created';
}

function cleanActions(rows) {
  if (!Array.isArray(rows) || rows.length > 9) throw new Error('Invalid quick actions.');
  const field = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  return rows.map(row => ({ label: field(row?.label, 60), prompt: field(row?.prompt, 4000) }));
}
module.exports = { modeActions, actionPreset, actionDefaults, cleanActions, quickReplyEvent };

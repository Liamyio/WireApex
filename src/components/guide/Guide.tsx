import { ArrowRight, ArrowUp, BookOpen, MousePointer2 } from 'lucide-react'
import type { Page } from '../../App'
import { FULL_NAME } from '../../brand'
import { comparisons, faqs, groups, questions, type Feature } from './content'

const places: Record<Exclude<Page, 'guide'>, string> = {
  config: '连接配置',
  terminal: '通信终端',
  scope: '波形示波器',
  scanner: '波特率侦探',
  modbus: 'Modbus RTU',
}

function Article({ item, mobile, go }: { item: Feature; mobile: boolean; go: (page: Page) => void }) {
  // The connection settings are always in view beside this page on a computer.
  const place = item.page !== 'guide' && (mobile || item.page !== 'config') ? places[item.page] : null
  return (
    <article>
      <header className="row spread">
        <h4 id={`guide-${item.id}`} tabIndex={-1}>
          {item.name}
        </h4>
        {place && (
          <button className="subtle-link" onClick={() => go(item.page)}>
            {place === 'Modbus RTU' ? '去 ' : '去'}
            {place}
            <ArrowRight size={14} />
          </button>
        )}
      </header>
      <p className="guide-what">{item.what}</p>
      <dl>
        <dt>解决什么</dt>
        <dd>{item.solves}</dd>
        <dt>有什么效果</dt>
        <dd>{item.gives}</dd>
        <dt>什么时候用</dt>
        <dd>
          <ul>
            {item.when.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </dd>
        <dt>怎么用</dt>
        <dd>
          <ol>
            {item.steps.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ol>
        </dd>
        {item.notes && (
          <>
            <dt>要注意</dt>
            <dd>
              <ul>
                {item.notes.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
    </article>
  )
}

/** Stays mounted like the other pages, so the place in the text is kept. */
export function Guide({ mobile, go }: { mobile: boolean; go: (page: Page) => void }) {
  const jump = (id: string) => {
    const target = document.getElementById(`guide-${id}`)
    target?.scrollIntoView({ block: 'start' })
    target?.focus({ preventScroll: true })
  }
  const link = (id: string, name: string) => (
    <li key={id}>
      <button onClick={() => jump(id)}>{name}</button>
    </li>
  )
  return (
    <section className="panel tool-panel guide">
      <header className="panel-header">
        <h2>
          <BookOpen />
          功能介绍
        </h2>
        {mobile && (
          <button className="subtle-link" onClick={() => jump('top')}>
            <ArrowUp size={14} />
            回到顶部
          </button>
        )}
      </header>
      <div className="guide-body">
        {!mobile && (
          <div className="guide-toc" role="navigation" aria-label="介绍目录">
            <ul>{link('top', '我想做什么')}</ul>
            {groups.map((group) => (
              <div key={group.name}>
                <h3>{group.name}</h3>
                <ul>{group.features.map((f) => link(f.id, f.name))}</ul>
              </div>
            ))}
            <h3>对比和答疑</h3>
            <ul>
              {link('compare', '容易混的功能')}
              {link('faq', '常见疑问')}
            </ul>
          </div>
        )}
        <div className="guide-text">
          <section>
            <h3 id="guide-top" tabIndex={-1}>
              我想做什么
            </h3>
            <ul className="guide-questions">
              {questions.map(([want, id, name]) => (
                <li key={want}>
                  <button onClick={() => jump(id)}>
                    <span>{want}</span>
                    <b>
                      {name}
                      <ArrowRight size={14} />
                    </b>
                  </button>
                </li>
              ))}
            </ul>
            <p className="guide-tip">
              <MousePointer2 size={16} />
              把鼠标停在功能按钮上，会显示它的作用。手机上长按也能看到，停止和断开按钮除外。用键盘时，按 Tab
              移过去就行。 在这里看介绍，不会断开连接，也不会丢数据。
            </p>
          </section>
          {groups.map((group) => (
            <section key={group.name}>
              <h3>{group.name}</h3>
              {group.features.map((item) => (
                <Article key={item.id} item={item} mobile={mobile} go={go} />
              ))}
            </section>
          ))}
          <section>
            <h3 id="guide-compare" tabIndex={-1}>
              容易混的功能
            </h3>
            {comparisons.map((c) => (
              <article key={c.id}>
                <h4>{c.title}</h4>
                <p className="guide-what">{c.answer}</p>
                <div className="table-wrap">
                  <table className="guide-table" style={{ minWidth: 90 + c.columns.length * 140 }}>
                    <thead>
                      <tr>
                        <th>
                          <span className="sr-only">比较</span>
                        </th>
                        {c.columns.map((name) => (
                          <th key={name}>{name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {c.rows.map(([name, ...cells]) => (
                        <tr key={name}>
                          <th scope="row">{name}</th>
                          {cells.map((text, i) => (
                            <td key={i}>{text}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </article>
            ))}
          </section>
          <section>
            <h3 id="guide-faq" tabIndex={-1}>
              常见疑问
            </h3>
            {faqs.map(([question, answer]) => (
              <article key={question}>
                <h4>{question}</h4>
                <p className="guide-what">{answer}</p>
              </article>
            ))}
          </section>
          <p className="guide-end">
            <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" />
            {FULL_NAME} <code>v1.0.0</code>
          </p>
        </div>
      </div>
    </section>
  )
}

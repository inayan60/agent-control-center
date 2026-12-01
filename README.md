# Agent Control Center — laboratório local

Dashboard local para entender definições de agentes, skills, configuração e capacidades de execução sem confundir observação com controle. Esta edição preserva o aplicativo real em Next.js/TypeScript, seus serviços e testes; não é um painel fictício nem uma promessa de autonomia pronta.

## Escopo e estado

O padrão é **demo offline, localhost e API somente leitura**. Uma definição sintética `demo-reviewer` é carregada de `demo/claude`; não há sessões reais, credenciais, catálogos pessoais, banco original ou transcripts distribuídos. O banco do próprio demo é criado em `.demo-data/`, ignorado pelo Git. As telas mantêm estados vazios, indisponíveis e bloqueados em vez de inventar atividade.

A execução gerenciada real continua bloqueada: a restrição completa de ferramentas e a aplicação da política de aprovação não foram demonstradas para um runtime real. Testes de ciclo de vida usam executáveis locais de fixture e decisões determinísticas, **sem inferência nem ferramentas reais**. Watchdog, tarefas agendadas, transferência autônoma de escritor e retomada real não integram esta distribuição. Não reativamos nem alteramos qualquer instalação original.

## Arquitetura

```text
Next.js / React → rotas HTTP / SSE → AgentControlRuntime único
                                  ├─ configuração + política de arquivos
                                  ├─ SQLite / índices / histórico
                                  ├─ poller compartilhado / snapshots
                                  ├─ clientes Claude e transporte Codex
                                  └─ ciclo de vida e coordenação de aprovações
```

Os módulos funcionais foram mantidos, inclusive validação YAML, escopos, projeção de segredos, limites de arquivo, histórico, approvals e contenção de processos. O runtime externo não é descoberto pelo PATH e nenhuma pasta pessoal é selecionada por padrão. Não há shell genérico nem execução a partir de texto enviado pelo navegador. Recursos mutáveis conservam implementação/testes, mas são negados na fronteira HTTP por padrão; alguns controles da interface permanecem visíveis e retornam a recusa explícita.

## Instalação e execução

Node.js 24+ e npm. As versões exatas são as do `package-lock.json`. As dependências foram preservadas, com uma atualização de segurança fundamentada: Next.js e eslint-config-next passaram de 16.4.2 para 16.4.6 após o build e `npm audit` identificarem vulnerabilidades na versão original. O lockfile também recebeu correções compatíveis de dependências transitivas por `npm audit fix`. Nenhum módulo funcional foi removido para contornar o build. Validação desta entrega: Windows x64 com Node 26.13.1 e npm 11.15.0. As fontes são pacotes locais, sem CDN em runtime.

```powershell
npm ci
npm run preflight
npm run dev
```

Abra `http://127.0.0.1:3000`, Agents e Skills para inspecionar as definições do demo. Sessions e Managed comunicam a ausência de runtime ou a capacidade bloqueada.

```powershell
npm run lint
npm run typecheck
npm test
npm run build
node scripts/offline-smoke.mjs
node --test tests/offline-smoke.test.mjs
npm start
```

`dev` e `start` fazem bind explícito em `127.0.0.1`. `ACC_PORT` permite escolher outra porta local entre 1024 e 65535. `ACC_DATA_DIR`, quando definido, deve ser absoluto e conter somente dados privados desta cópia. O smoke inicia e encerra seu próprio servidor compilado na porta 3347, usa somente o demo e valida HTML, configuração, bloqueio de mutações, origem e execução gerenciada. O banco do smoke fica em um diretório exclusivo criado com `mkdtemp` em `os.tmpdir()`, fora de `.demo-data`, e é removido somente depois de seu servidor encerrar. A regressão dedicada requer o build e verifica a limpeza, a ausência de subdiretórios novos em `.demo-data` e o startup normal seguinte; usa também a porta 3348. Não execute esses checks enquanto as respectivas portas estiverem em uso.

`npm ci` precisa do registro npm; os testes e o demo não precisam de provedores nem de infraestrutura. O preflight verifica carregamento nativo de SQLite e FTS5. Helpers nativos de escrita/contenção preservados precisam de compilador .NET Framework no Windows ou C em plataformas POSIX; falham fechados se indisponíveis. Não há alegação de validação Linux/macOS nesta entrega.

## Opt-in e limites de segurança

- `ACC_ENABLE_RUNTIME=1` permite escolher explicitamente `CLAUDE_CONFIG_DIR` e `ACC_CLAUDE_EXECUTABLE` absolutos para experimentação revisada. Sem esse opt-in, seletores herdados não ativam runtime; não há busca automática por executáveis. Observação via CLI pode acordar serviços e não é uma consulta puramente sem efeitos.
- `ACC_ENABLE_MUTATIONS=1` abre a fronteira HTTP para os fluxos existentes, que ainda exigem validação Host/Origin, CSRF e confirmação/diff quando aplicável. Isso **não habilita execução gerenciada real**, nem remove seus bloqueios. Não ative com dados reais sem revisão própria.
- `ACC_TESTING` e variáveis `ACC_FAKE_*` destinam-se exclusivamente aos testes sintéticos. Não as use para alegar aceitação real.
- Nenhum hook é instalado automaticamente. Indexação de conteúdo permanece opt-in; a redação é best-effort, não garantia de remoção de todo segredo.

O modelo de ameaça inclui DNS rebinding, sites externos tentando usar localhost, caminhos maliciosos, symlinks/junctions, injeção de argumentos, conteúdo não confiável e decisões de aprovação fora do contexto correto. O código conserva CSP, Host/Origin, capacidades de arquivo, argv com `shell:false`, identidade de turn/conexão e expiração de aprovações. Localhost não protege contra um processo malicioso já executado pelo mesmo usuário. Não exponha o servidor na LAN ou Internet. Backups e índices produzidos por opt-in podem conter informações sensíveis e devem permanecer privados.

## Proveniência e validação honesta

`SOURCE-ALLOWLIST.json` registra arquivos reaproveitados explicitamente. Documentos históricos, provas operacionais, perfis de navegador, bancos, logs, tarefas locais e catálogos pessoais não foram importados. Os testes usam diretórios temporários e executáveis fake; um teste específico de POSIX pode ser pulado no Windows. O sucesso de fixtures não comprova lifecycle, autonomia ou revisão por modelo real.

O README, o demo, os testes de limites de publicação e o smoke desta edição são novos.

## Licença

O código desta distribuição está sob [MIT](LICENSE), com autorização do titular. Dependências, fontes tipográficas e produtos citados mantêm seus próprios termos; não há afiliação ou endosso dos fornecedores.

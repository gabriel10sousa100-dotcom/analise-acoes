# Prompt: dossie confiavel de uma empresa listada (B3) para o projeto

Use este prompt com o Claude (com busca na web e leitura de PDFs). Troque os campos entre [colchetes].
O resultado vira um arquivo em `Conteudo para IA/` que o Assistente IA do app le.

---

Atue como analista de acoes que so aceita dado verificavel. Preciso de um dossie atualizado da empresa **[NOME] ([TICKER])**, para eu consultar depois no meu app de analise de acoes.

## Regras de fonte (obrigatorias)
1. Fonte primaria: site de Relacoes com Investidores da propria empresa e CVM/RAD (ITR, DFP, Formulario de Referencia, release de resultados, fatos relevantes, comunicados de proventos). Abra e leia o documento; nao use so o trecho da busca.
2. Fonte secundaria (noticia, agregador, Investidor10, Status Invest, etc.) PODE ser usada quando a fonte primaria nao estiver acessivel, mas sempre com aviso explicito: marque o numero como "SECUNDARIA (noticia)", cite o veiculo e a URL, e liste no cabecalho do arquivo quais numeros dependem de fonte secundaria. A fonte primaria sempre tem prioridade: se existir RI/CVM para o numero, use-a e descarte a noticia. Se a noticia divergir do RI, prevalece o RI e a divergencia e registrada.
3. Cada numero deve trazer: valor, unidade, periodo, tipo (reportado ou normalizado), documento de origem, pagina ou secao e URL.
4. Se nao achar na fonte primaria, escreva "NAO CONFIRMADO" em vez de estimar. Nunca preencha lacunas de memoria.
5. Se duas fontes divergirem, mostre as duas e diga qual voce considera correta e por que.
6. Informe a data de hoje e a data de publicacao de cada documento usado. Deve ser o ultimo ITR/DFP disponivel.

## O que levantar
**A. Demonstracoes (ultimos 5 trimestres e 3 anos):** receita liquida, EBITDA, lucro liquido reportado e normalizado, divida bruta, caixa, divida liquida, patrimonio liquido, fluxo de caixa operacional, capex.
**B. Capital:** numero de acoes por classe (ON/PN) na data-base do ultimo ITR, acoes em tesouraria, recompras.
**C. Proventos:** dividendos e JCP declarados nos ultimos 24 meses (valor por acao, data-com, data de pagamento, valor total) e a politica de distribuicao formal.
**D. Indicadores derivados (calcule voce, mostrando a conta):**
 - Lucro liquido 12M = soma dos 4 ultimos trimestres (reportado e normalizado)
 - LPA 12M = lucro 12M / acoes em circulacao
 - VPA = patrimonio liquido / acoes
 - ROE = lucro 12M / patrimonio liquido medio
 - Payout = proventos declarados 12M / lucro 12M
 - Divida liquida / EBITDA 12M
 Diga exatamente qual definicao usou (normalizado ou reportado, patrimonio medio ou final).
**E. Guidance e eventos:** guidance vigente, mudancas societarias, assembleias, riscos citados pela administracao.
**F. Conferencia:** compare seus indicadores com os que estao na tabela abaixo e liste as diferencas.

[COLE AQUI a linha atual da tabela do app para a empresa, se houver]

## Formato da resposta
Entregue um unico arquivo Markdown chamado `[TICKER]_AAAA-MM-DD.md` com:
1. Cabecalho: empresa, ticker, data da consulta, periodo mais recente coberto, **nivel de confianca (alto/medio/baixo)** e o motivo.
2. Tabela principal: indicador | valor | periodo | tipo | fonte (documento, pagina, URL) | status (CONFIRMADO / SECUNDARIA / NAO CONFIRMADO).
3. Memoria de calculo dos indicadores derivados.
4. Divergencias entre fontes.
5. Resumo de 5 linhas para leitura rapida.
6. Lista de pendencias: o que nao consegui confirmar e onde procurar.
No fim, uma linha de metadados: `proxima_revisao: AAAA-MM-DD` (depois do proximo resultado trimestral).

Nao de recomendacao de compra ou venda; so dados e analise dos numeros.

---

## Quando rodar de novo (recorrencia)
- Apos cada divulgacao trimestral de resultado (ITR): normalmente fevereiro/marco, maio, agosto e novembro.
- Quando houver fato relevante, mudanca de politica de proventos ou operacao societaria.
- Antes de uma decisao grande de aporte na empresa.

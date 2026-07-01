# NestJS Auth Refresh Challenge

## Contexto

Este projeto implementa uma solução para o problema proposto no desafio técnico:

> Usuários estão sendo deslogados aleatoriamente durante o processo de renovação da sessão.

Como o desafio permite mockar o Supabase/GoTrue e não há acesso ao ambiente de produção, toda a investigação foi conduzida em um ambiente controlado utilizando um simulador do comportamento relevante do GoTrue.

---

# Objetivo

Investigar a hipótese apresentada no desafio:

> Uma condição de corrida durante o refresh do token pode invalidar a sessão quando múltiplas requisições utilizam o mesmo refresh token.

A solução deveria:

- reproduzir o comportamento observado;
- implementar uma estratégia para evitar concorrência durante o refresh;
- validar corretamente JWTs;
- fornecer logs suficientes para diagnosticar problemas;
- possuir testes automatizados.

---

# Investigação

Antes de implementar qualquer correção, preferi reproduzir a hipótese proposta pelo desafio.

Para isso, criei um simulador do GoTrue contendo apenas os comportamentos necessários para esta investigação:

- Refresh Token Rotation (refresh tokens de uso único);
- emissão de um novo par de tokens após o refresh;
- janela de reutilização configurável (`reuseInterval`);
- emissão de JWTs assinados para validação pelo `JwtGuard`.

O objetivo do simulador não é reproduzir toda a implementação do GoTrue, mas apenas o comportamento necessário para validar a hipótese em um ambiente controlado.

Durante essa etapa também consultei a documentação oficial do Supabase Auth e parte do código-fonte do GoTrue para entender como o serviço trata refresh token rotation e reutilização de refresh tokens.

---

# Reprodução da hipótese

Sem qualquer mecanismo de sincronização, duas requisições utilizando o mesmo refresh token produzem o seguinte comportamento:

```text
Request A
    |
    +--> GoTrue
          |
          +--> ACCESS_TOKEN_2
          +--> REFRESH_TOKEN_2

Request B
    |
    +--> GoTrue
          |
          +--> refresh_token_already_used
```

Resultado observado:

- a primeira requisição renova a sessão;
- a segunda reutiliza um refresh token já consumido;
- o cliente pode interpretar esse erro como sessão inválida e realizar logout.

---

# Solução

Após reproduzir a hipótese, comparei três estratégias:

- Single Flight
- Redis Distributed Lock
- Reuse Window

Optei por **Redis Distributed Lock** por dois motivos:

- continua funcionando corretamente em ambientes com múltiplas instâncias;
- está alinhado ao contexto da vaga, que enfatiza Redis e sistemas distribuídos.

A estratégia adotada foi:

```text
                REFRESH_TOKEN_1

           ┌──────────────┐
           │              │
      Request A      Request B
           │              │
           └──────┬───────┘
                  │
        Redis Distributed Lock
                  │
       ┌──────────┴──────────┐
       │                     │
  Lock adquirido      Lock ocupado
       │                     │
       ▼                     │
 GoTrue Simulator            │
       │                     │
 ACCESS_TOKEN_2              │
 REFRESH_TOKEN_2             │
       │                     │
 salva resultado             │
 no cache                    │
       │                     │
 libera lock                 │
                             ▼
               consulta resultado
                    no cache
                             │
                 ACCESS_TOKEN_2
                 REFRESH_TOKEN_2
```

Dessa forma:

- apenas uma requisição realiza o refresh;
- as demais reutilizam exatamente o mesmo resultado;
- nenhuma chamada concorrente reutiliza um refresh token já consumido.

---

# Decisões de arquitetura

## Redis Distributed Lock

Foi escolhido para serializar o acesso ao refresh token mesmo em cenários com múltiplas instâncias da aplicação.

Embora Single Flight resolva bem ambientes de uma única instância, Redis Lock continua correto mesmo com escalabilidade horizontal.

---

## Cache do resultado

O lock sozinho não resolve completamente o problema.

Após concluir o refresh, o resultado é armazenado temporariamente para que requisições concorrentes reutilizem exatamente o mesmo par de tokens.

Isso evita chamadas duplicadas ao GoTrue.

---

## Releitura do cache

Depois de adquirir o lock é realizada uma nova consulta ao cache.

Essa etapa elimina uma pequena janela de corrida onde outra requisição poderia concluir o refresh entre a primeira leitura do cache e a aquisição do lock.

---

## TTL do lock

O lock possui tempo de expiração para evitar locks órfãos caso o processo seja encerrado antes de liberar o lock.

Na execução normal o lock é removido imediatamente após o refresh.

O TTL atua apenas como mecanismo de segurança para recuperação em caso de falha.

---

# JWT Guard

O `JwtGuard` valida:

- assinatura;
- expiração;
- issuer;
- tolerância configurável para **clock skew**.

A tolerância evita rejeições indevidas em ambientes distribuídos onde pequenos desvios de relógio podem ocorrer entre servidores.

---

# Observabilidade

Foram adicionados logs estruturados para facilitar a investigação de problemas relacionados à autenticação.

Os principais eventos registrados são:

- refresh iniciado;
- refresh concluído com sucesso;
- cache hit;
- cache hit após aquisição do lock;
- timeout ao adquirir lock;
- erro durante refresh;
- JWT rejeitado;
- requisições Unauthorized.

---

# Testes

Os testes foram organizados em três grupos.

## Parte 1 — Reprodução da hipótese

Valida:

- refresh tokens de uso único;
- concorrência utilizando o mesmo refresh token;
- comportamento da janela de reutilização.

---

## Parte 2 — Mitigação

Valida:

- duas requisições concorrentes recebem exatamente a mesma sessão;
- apenas uma chamada chega ao GoTrue Simulator;
- isolamento entre sessões distintas;
- tratamento de refresh token inválido.

---

## Parte 3 — JwtGuard

Valida:

- JWT válido;
- JWT expirado;
- clock skew;
- assinatura inválida.

Ao todo são **12 testes automatizados**, cobrindo reprodução da hipótese, mitigação e validação de autenticação.

---

# Limitações

Este projeto **não implementa toda a lógica interna do GoTrue**.

Foi construído um simulador contendo apenas os comportamentos necessários para reproduzir a hipótese proposta no desafio.

Também não foram implementadas estratégias mais avançadas como:

- lock renewal;
- Redlock;
- recuperação após falhas entre o provedor de autenticação e o cache.

Essas seriam evoluções naturais para um ambiente de produção.

---

# Como executar

Instale as dependências:

```bash
npm install
```

Inicie a aplicação:

```bash
npm run start:dev
```

> **É necessário ter um Redis disponível em `localhost:6379`.**
>
> Exemplo:
>
> ```bash
> docker run --rm -p 6379:6379 redis:alpine
> ```

---

# Executar os testes

```bash
npm test
```

Os testes utilizam `ioredis-mock`, portanto **não dependem de Redis nem de serviços externos**.

---

# Estrutura do projeto

```text
src/
├── auth/
│   ├── guards/
│   ├── interceptors/
│   ├── auth.controller.ts
│   ├── auth.module.ts
│   ├── auth.service.ts
│   └── redis.token.ts
├── gotrue-simulator/
│   ├── gotrue-simulator.controller.ts
│   ├── gotrue-simulator.module.ts
│   └── gotrue-simulator.service.ts
├── app.module.ts
└── main.ts

test/
└── concurrent-refresh.e2e-spec.ts
```

---

# Conclusão

O objetivo deste projeto não foi reproduzir integralmente o comportamento do GoTrue, mas investigar a hipótese apresentada no desafio, reproduzi-la em um ambiente controlado e implementar uma estratégia de sincronização capaz de evitar invalidações indevidas de sessão.

Durante a implementação procurei manter o simulador simples, separar claramente a responsabilidade entre o simulador e a camada de autenticação da aplicação e justificar cada decisão de arquitetura tomada.

---

## Limitações

Esta implementação prioriza simplicidade e clareza para reproduzir e resolver a hipótese proposta no desafio.

Em um ambiente de produção, melhorias como lock renewal, métricas, tracing distribuído e estratégias mais avançadas de recuperação poderiam ser consideradas conforme os requisitos do sistema.

# Referências consultadas

Durante a investigação foram consultadas as seguintes referências:

- Supabase Auth – Sessions  
  https://supabase.com/docs/guides/auth/sessions

- Supabase Auth (GoTrue) – Código-fonte  
  https://github.com/supabase/auth

- NestJS Authentication  
  https://docs.nestjs.com/security/authentication
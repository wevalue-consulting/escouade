import { describe, expect, test } from "bun:test";
import {
  emailAddressAllowed,
  emailDomainAllowed,
  normalizeEmailAddress,
} from "../src/auth/email-domain";

// Why this exists at all, and what it cannot do, is in `server/src/auth/email-domain.ts`.
describe("whether an address may sign in", () => {
  test("an empty list admits everybody, so an upgrade locks nobody out", () => {
    expect(emailDomainAllowed("anyone@anywhere.test", [])).toBe(true);
    expect(emailDomainAllowed(null, [])).toBe(true);
  });

  test("a named domain admits its own and refuses the rest", () => {
    expect(emailDomainAllowed("a@example.com", ["example.com"])).toBe(true);
    expect(emailDomainAllowed("a@other.test", ["example.com"])).toBe(false);
  });

  test("both sides are reduced to one spelling before they are compared", () => {
    // The list as somebody writes it: quoted with an @, shouted, with a root dot.
    expect(emailDomainAllowed("a@example.com", ["@Example.COM."])).toBe(true);
    expect(emailDomainAllowed("A@EXAMPLE.COM.", ["example.com"])).toBe(true);
    // An IDN matches whichever way either side spells it, because both go through IDNA.
    expect(emailDomainAllowed("a@exämple.com", ["xn--exmple-cua.com"])).toBe(
      true,
    );
    expect(emailDomainAllowed("a@xn--exmple-cua.com", ["exämple.com"])).toBe(
      true,
    );
  });

  /**
   * The reason this is an exact match and not a suffix one.
   *
   * Every address below ends with the allowed domain as a string and none of them is at it. A
   * suffix check admits all four, which is the usual way a host rule fails.
   */
  test("does not admit a lookalike that merely ends with the domain", () => {
    for (const email of [
      "a@evil-example.com",
      "a@notexample.com",
      "a@example.com.attacker.test",
      "a@sub.example.com",
    ]) {
      expect(emailDomainAllowed(email, ["example.com"])).toBe(false);
    }
  });

  test("a quoted local part may carry an @, and an unquoted one may not", () => {
    // `"a@b"@example.com` is a legal address at example.com, so the last @ is the separator.
    expect(emailDomainAllowed('"a@b"@example.com', ["example.com"])).toBe(true);
    // `x@evil.test@example.com` is not an address at all. Reading it as the last @ says would
    // admit an attacker-chosen local part to a deployment that named example.com.
    expect(
      emailDomainAllowed("attacker@evil.test@example.com", ["example.com"]),
    ).toBe(false);
  });

  test("refuses an address it cannot read, once a list exists", () => {
    for (const value of [null, undefined, "", "person", "person@", "@x.test"]) {
      expect(emailDomainAllowed(value, ["example.com"])).toBe(false);
    }
  });

  test("an entry that names no domain matches nothing", () => {
    // config.ts refuses this at start-up rather than shipping it; belt and braces here.
    expect(emailDomainAllowed("a@example.com", [""])).toBe(false);
  });
});

/*
 * Escouade (#633, spec 17, question 17) : la liste d'adresses admises (`SIGNIN_ALLOWED_EMAILS`), qui
 * réserve une instance à un service. Mêmes règles d'écriture que les domaines, correspondance exacte.
 */
describe("Escouade (#633) : une adresse est-elle dans la liste des adresses admises ?", () => {
  test("une liste vide admet tout le monde : rien ne change sans liste", () => {
    expect(emailAddressAllowed("qui@importe.test", [])).toBe(true);
    expect(emailAddressAllowed(null, [])).toBe(true);
  });

  test("une adresse nommée est admise, une autre du même domaine est refusée", () => {
    const liste = ["alice@finances.test"];
    expect(emailAddressAllowed("alice@finances.test", liste)).toBe(true);
    expect(emailAddressAllowed("bruno@finances.test", liste)).toBe(false);
  });

  test("les deux côtés sont ramenés à une seule écriture", () => {
    expect(
      emailAddressAllowed("Alice@Finances.TEST.", [" alice@finances.test "]),
    ).toBe(true);
    expect(
      emailAddressAllowed("alice@finances.test", ["ALICE@@finances.test"]),
    ).toBe(false);
    expect(emailAddressAllowed("a@exämple.com", ["a@xn--exmple-cua.com"])).toBe(
      true,
    );
    expect(normalizeEmailAddress(" Alice@Exämple.COM. ")).toBe(
      "alice@xn--exmple-cua.com",
    );
  });

  test("correspondance exacte : ni sous-adresse, ni sous-domaine, ni partie locale à un second @", () => {
    const liste = ["alice@finances.test"];
    expect(emailAddressAllowed("alice+x@finances.test", liste)).toBe(false);
    expect(emailAddressAllowed("alice@rh.finances.test", liste)).toBe(false);
    expect(emailAddressAllowed("alice@finances.test@evil.test", liste)).toBe(
      false,
    );
    expect(
      emailAddressAllowed("x@evil.test@finances.test", [
        "x@evil.test@finances.test",
      ]),
    ).toBe(false);
  });

  test("une adresse illisible est refusée dès que la liste existe", () => {
    for (const value of [
      null,
      undefined,
      "",
      "alice",
      "alice@",
      "@finances.test",
    ]) {
      expect(emailAddressAllowed(value, ["alice@finances.test"])).toBe(false);
    }
    expect(normalizeEmailAddress("finances.test")).toBeUndefined();
  });
});

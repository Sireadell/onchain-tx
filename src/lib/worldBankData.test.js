import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indicatorFromText, yearFromText, looksLikeWdiQuestion } from './worldBankData.js';

test('indicatorFromText picks the USD series when the question rules out percent of GDP', () => {
  assert.equal(indicatorFromText('aggregate market capitalisation of listed domestic companies in Romania, not the percent-of-GDP series'), 'CM.MKT.LCAP.CD');
  assert.equal(indicatorFromText('market capitalization of listed domestic companies as a percent of GDP in Japan'), 'CM.MKT.LCAP.GD.ZS');
  assert.equal(indicatorFromText('Use the World Bank WDI series CM.MKT.LCAP.CD for Russia'), 'CM.MKT.LCAP.CD');
  assert.equal(indicatorFromText("the reported market-cap total for Canada's domestic listed companies"), 'CM.MKT.LCAP.CD');
});

test('yearFromText ignores the edition and archive wording', () => {
  assert.equal(yearFromText('in Romania at the end of 2022, in current USD? Read edition 202607 (2026 Jul) of WDI.'), '2022');
  assert.equal(yearFromText('The source revision is World Bank WDI 2026 Jul, archive version 202607. For Russia, find the year-end 2022 total.'), '2022');
  assert.equal(yearFromText("Use the WDI July 2026 archive edition (version 202607). Canada's companies at the close of 2022."), '2022');
});

test('looksLikeWdiQuestion spots WDI wording but not a plain company question', () => {
  assert.equal(looksLikeWdiQuestion('market cap per the World Bank WDI'), true);
  assert.equal(looksLikeWdiQuestion('Apple revenue in 2024'), false);
});

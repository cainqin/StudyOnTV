import assert from 'node:assert/strict';
import {analyzeObjects,analyzeRows,itemToRow,EXPORT_HEADERS,parseChoiceAnswer,parseBooleanAnswer} from './lib/bankImport.ts';

const headers = ['题型','题干','选项A','选项B','选项C','选项D','正确答案','可接受答案','参考答案','评分标准','科目','年级','难度','解析','状态','ID'];
const rows = [
  headers,
  ['单选','1+1=?','1','2','3','4','B','','','','数学','一年级','1','','启用',''],
  ['多选','偶数有？','1','2','3','4','B,D','','','','数学','一年级','2','','暂停',''],
  ['判断','地球是圆的','','','','','正确','','','','常识','三年级','1','','',''],
  ['填空','中国首都','','','','','','北京|北京市','','','常识','三年级','1','','',''],
  ['主观题','描述春天','','','','','','','说出一个特点','言之有理','语文','三年级','3','','',''],
];

const result = analyzeRows(rows,{existingStems:new Map()});
assert.equal(result.total,5);
assert.equal(result.errors.length,0);
assert.equal(result.items.length,5);
assert.equal(result.items[0].type,'single');
assert.equal(result.items[0].k,1);
assert.equal(result.items[1].type,'multiple');
assert.deepEqual(result.items[1].correctIndices,[1,3]);
assert.equal(result.items[1].enabled,false);
assert.equal(result.items[2].type,'boolean');
assert.equal(result.items[2].k,0);
assert.deepEqual(result.items[3].answers,['北京','北京市']);
assert.equal(result.items[4].modelAnswer,'说出一个特点');

const bad = analyzeRows([headers,['单选','坏题','甲','乙','','','F','','','','数学','','1','','','']],{existingStems:new Map()});
assert.equal(bad.items.length,0);
assert.equal(bad.errors.length,1);
assert.match(bad.errors[0].message,/超出选项范围/);

const dup = analyzeRows([headers,rows[1],rows[1]],{existingStems:new Map()});
assert.equal(dup.items.length,1);
assert.equal(dup.duplicates,1);

const json = analyzeObjects([
  {type:'single',q:'JSON 题',a:['甲','乙'],k:0,subject:'数学'},
  {type:'text',q:'填空',answers:['答案']},
],{existingStems:new Map()});
assert.equal(json.items.length,2);
assert.equal(json.items[0].type,'single');
assert.equal(json.items[1].type,'text');

assert.deepEqual(parseChoiceAnswer('A,C'),[0,2]);
assert.deepEqual(parseChoiceAnswer('2'),[1]);
assert.equal(parseBooleanAnswer('√'),0);
assert.equal(parseBooleanAnswer('×'),1);

const exported = itemToRow(result.items[0]);
assert.equal(exported.length,EXPORT_HEADERS.length);
assert.equal(exported[10],'B');

console.log('PASS bank import/export parsing');

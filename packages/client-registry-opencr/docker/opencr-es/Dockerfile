FROM elasticsearch:7.9.1

RUN /usr/share/elasticsearch/bin/elasticsearch-plugin install --batch analysis-phonetic

# OpenCR decision rules score with string-similarity-scoring; without it no rule matches.
COPY string-similarity-scoring-0.0.6-es7.9.1.zip /tmp/string-similarity-scoring.zip
RUN /usr/share/elasticsearch/bin/elasticsearch-plugin install --batch file:///tmp/string-similarity-scoring.zip \
    && rm -f /tmp/string-similarity-scoring.zip
